import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { RunnerError } from "./errors.js";
import { baseRef } from "./pulse.js";
import { redactSecrets } from "./security.js";
import { git } from "./snapshot.js";

/**
 * Git features beyond status (TODOS K5–K8):
 * - K5 why these lines: blame → commits → the change report the team agreed on (DevHub-Report trailer)
 * - K6 branch board: what each branch needs (push, pull, delete, look at)
 * - K7 release notes: commits between two tags, grouped by type, with their reports
 * - K8 CI: GitHub Actions runs and the failed step's log, through the gh CLI
 * Every function reads only; deleteMergedBranch is the one write, and only for a fully merged local branch.
 */

const Q = ["-c", "core.quotepath=false"];
const DAY = 86_400_000;
export const STALE_DAYS = 30;
const MAX_LINES = 500;
const REPORT_RE = /^DevHub-Report:\s*\S*?\.devhub\/reports\/([^/\s]+)\//im;

// ---------- shared: commit messages and their reports ----------

export interface CommitReport {
  id: string;
  title: string;
  summary: string;
  status: string;
  /** What the report says about one file (K5), when the file is in it. */
  file: { what: string; why: string } | null;
  reviewers: string[];
}

/** Report id and reviewers named in a commit message's trailers. */
export function trailersOf(message: string): { reportId: string | null; reviewers: string[] } {
  const m = REPORT_RE.exec(message.replace(/\\/g, "/"));
  const reviewers = [...message.matchAll(/^Reviewed-by:\s*(.+)$/gim)].map((x) => x[1].trim()).filter(Boolean);
  return { reportId: m ? m[1] : null, reviewers };
}

function readReport(root: string, id: string, file: string | null, reviewers: string[]): CommitReport | null {
  if (!/^[\w.-]{1,80}$/.test(id)) return null;
  try {
    const r = JSON.parse(fs.readFileSync(path.join(root, ".devhub", "reports", id, "report.json"), "utf8")) as {
      title?: string;
      summary?: string;
      status?: string;
      files?: Array<{ path?: string; what?: string; why?: string }>;
      reviews?: Array<{ by?: string; author?: string }>;
    };
    const norm = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
    const f = file ? (r.files ?? []).find((x) => x.path && (norm(x.path) === norm(file) || norm(file).endsWith(`/${norm(x.path)}`) || norm(x.path).endsWith(`/${norm(file)}`))) : null;
    const fromReviews = (r.reviews ?? []).map((x) => x.by ?? x.author ?? "").filter(Boolean);
    return {
      id,
      title: String(r.title ?? id).slice(0, 200),
      summary: String(r.summary ?? "").slice(0, 600),
      status: String(r.status ?? ""),
      file: f ? { what: String(f.what ?? ""), why: String(f.why ?? "") } : null,
      reviewers: [...new Set([...reviewers, ...fromReviews])],
    };
  } catch {
    return null;
  }
}

// ---------- K5: why these lines ----------

export interface WhyCommit {
  sha: string;
  /** False for lines not committed yet. */
  committed: boolean;
  author: string;
  at: number;
  subject: string;
  /** First lines of the body, trailers left out. */
  body: string;
  /** How many of the asked lines this commit last touched. */
  lines: number;
  reviewers: string[];
  reportId: string | null;
  report: CommitReport | null;
}

export interface WhyResult {
  file: string;
  start: number;
  end: number;
  commits: WhyCommit[];
}

const ZERO = /^0{40}$/;

/** Who last changed lines start..end of a file, why (commit message) and what the team agreed (change report). */
export function whyLines(root: string, file: string, start: number, end: number): WhyResult {
  if (!git(root, ["rev-parse", "--is-inside-work-tree"]).ok) throw new RunnerError("bad_request", "git 저장소가 아닙니다");
  const rel = String(file ?? "").replace(/\\/g, "/").replace(/^\.\//, "");
  const abs = path.resolve(root, rel);
  const inside = path.relative(path.resolve(root), abs);
  if (!rel || inside.startsWith("..") || path.isAbsolute(inside)) throw new RunnerError("bad_request", "프로젝트 안의 파일을 고르세요");
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new RunnerError("bad_request", `파일이 없습니다: ${rel}`);
  const s = Math.floor(Number(start));
  let e = Math.floor(Number(end));
  if (!Number.isFinite(s) || !Number.isFinite(e) || s < 1 || e < s) throw new RunnerError("bad_request", "줄 범위가 잘못되었습니다 (1 이상, 끝 ≥ 시작)");
  // Past the end: the start must be in the file, the end is cut to its last line.
  const total = fs.readFileSync(abs, "utf8").replace(/\n$/, "").split("\n").length;
  if (s > total) throw new RunnerError("bad_request", `줄 범위가 파일 길이를 넘습니다: ${total}줄짜리 파일`);
  e = Math.min(e, total);
  if (e - s + 1 > MAX_LINES) throw new RunnerError("bad_request", `한 번에 ${MAX_LINES}줄까지 봅니다`);
  const r = git(root, [...Q, "blame", "--porcelain", "-L", `${s},${e}`, "--", inside.split(path.sep).join("/")]);
  if (!r.ok) {
    if (/no such path|not tracked|no such ref/i.test(r.err)) throw new RunnerError("bad_request", `git이 모르는 파일입니다(아직 커밋 안 됨): ${rel}`);
    if (/has only \d+ lines?|invalid line range|-L/i.test(r.err)) throw new RunnerError("bad_request", `줄 범위가 파일 길이를 넘습니다: ${r.err.slice(0, 120)}`);
    throw new RunnerError("bad_request", `git blame 실패: ${r.err.slice(0, 200)}`);
  }
  // Porcelain: a header "<sha> <orig> <final> [n]" before each line, the commit's fields only the first time.
  const info = new Map<string, { author: string; at: number; subject: string; lines: number }>();
  let cur: string | null = null;
  for (const line of r.out.split("\n")) {
    const h = /^([0-9a-f]{40}) \d+ \d+/.exec(line);
    if (h) {
      cur = h[1];
      if (!info.has(cur)) info.set(cur, { author: "", at: 0, subject: "", lines: 0 });
      continue;
    }
    if (!cur) continue;
    const c = info.get(cur)!;
    if (line.startsWith("\t")) c.lines++;
    else if (line.startsWith("author ")) c.author = line.slice(7).trim();
    else if (line.startsWith("author-time ")) c.at = Number(line.slice(12)) * 1000;
    else if (line.startsWith("summary ")) c.subject = line.slice(8).trim();
  }
  const commits: WhyCommit[] = [];
  for (const [sha, c] of info) {
    if (ZERO.test(sha)) {
      commits.push({ sha, committed: false, author: "아직 커밋 안 됨", at: c.at, subject: "아직 커밋하지 않은 변경", body: "", lines: c.lines, reviewers: [], reportId: null, report: null });
      continue;
    }
    const msg = git(root, ["log", "-1", "--format=%B", sha]).out;
    const t = trailersOf(msg);
    const body = msg
      .split("\n")
      .slice(1)
      .filter((l) => l.trim() && !/^[\w-]+:\s/.test(l))
      .slice(0, 4)
      .join("\n")
      .trim();
    commits.push({ sha, committed: true, author: c.author, at: c.at, subject: c.subject, body: redactSecrets(body).slice(0, 600), lines: c.lines, reviewers: t.reviewers, reportId: t.reportId, report: t.reportId ? readReport(root, t.reportId, rel, t.reviewers) : null });
  }
  // Lines not committed yet carry "now" as their time: they go last among equals, not first.
  commits.sort((a, b) => b.lines - a.lines || Number(b.committed) - Number(a.committed) || b.at - a.at);
  return { file: rel, start: s, end: e, commits };
}

const day = (t: number) => (t ? new Date(t).toISOString().slice(0, 10) : "-");

/** Plain Korean text for the control chat and MCP. */
export function whyText(w: WhyResult): string {
  const out = [`${w.file} ${w.start}~${w.end}줄을 마지막으로 바꾼 커밋 ${w.commits.filter((c) => c.committed).length}개`];
  for (const c of w.commits) {
    if (!c.committed) {
      out.push(`- ${c.lines}줄은 아직 커밋하지 않은 변경입니다`);
      continue;
    }
    out.push(`- ${c.sha.slice(0, 7)} ${day(c.at)} ${c.author}: ${c.subject} (${c.lines}줄)`);
    if (c.body) out.push(`  커밋 설명: ${c.body.replace(/\s*\n\s*/g, " / ")}`);
    if (c.report) {
      out.push(`  변경 보고서 "${c.report.title}" (${c.report.status || "상태 모름"})${c.report.reviewers.length ? ` · 동의: ${c.report.reviewers.join(", ")}` : ""}`);
      if (c.report.file) out.push(`  이 파일: ${c.report.file.what}${c.report.file.why ? ` · 이유: ${c.report.file.why}` : ""}`);
      else if (c.report.summary) out.push(`  요약: ${c.report.summary}`);
    } else if (c.reportId) out.push(`  변경 보고서 ${c.reportId}가 커밋에 적혀 있지만 이 PC에 없습니다`);
    else if (c.reviewers.length) out.push(`  검토: ${c.reviewers.join(", ")}`);
    else out.push("  변경 보고서 없이 들어간 커밋");
  }
  return out.join("\n");
}

// ---------- K6: branch board ----------

export interface BranchRow {
  name: string;
  kind: "local" | "remote";
  current: boolean;
  upstream: string | null;
  /** Commits not on the upstream (or on the base, for a branch with no upstream). */
  ahead: number;
  behind: number;
  /** The upstream was deleted on the remote. */
  gone: boolean;
  merged: boolean;
  stale: boolean;
  lastAt: number;
  lastSubject: string;
  /** What to do, in order of importance. */
  advice: string[];
  /** A local, fully merged, not checked-out branch: deleteMergedBranch will take it. */
  canDelete: boolean;
}

export interface BranchBoard {
  base: string | null;
  current: string | null;
  rows: BranchRow[];
}

const shortBase = (base: string | null) => (base ? base.replace(/^[^/]+\//, "") : null);

export function branchBoard(root: string, now = Date.now()): BranchBoard {
  if (!git(root, ["rev-parse", "--is-inside-work-tree"]).ok) throw new RunnerError("bad_request", "git 저장소가 아닙니다");
  const base = baseRef(root);
  const baseName = shortBase(base);
  const merged = new Set<string>();
  const remoteMerged = new Set<string>();
  if (base) {
    const m = git(root, ["branch", "--merged", base, "--format=%(refname:short)"]);
    for (const l of m.ok ? m.out.split("\n") : []) if (l.trim()) merged.add(l.trim());
    const rm = git(root, ["branch", "-r", "--merged", base, "--format=%(refname:short)"]);
    for (const l of rm.ok ? rm.out.split("\n") : []) if (l.trim()) remoteMerged.add(l.trim());
  }
  const refs = git(root, ["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)%09%(upstream:short)%09%(upstream:track)%09%(committerdate:unix)%09%(HEAD)%09%(contents:subject)", "refs/heads"]);
  const rows: BranchRow[] = [];
  let current: string | null = null;
  for (const line of refs.ok ? refs.out.split("\n") : []) {
    if (!line.trim()) continue;
    const [name, upstream, track, ct, head, subject] = line.split("\t");
    const isCurrent = head === "*";
    if (isCurrent) current = name;
    const gone = /\bgone\b/.test(track ?? "");
    let ahead = Number(/ahead (\d+)/.exec(track ?? "")?.[1] ?? 0);
    const behind = Number(/behind (\d+)/.exec(track ?? "")?.[1] ?? 0);
    const isBase = name === baseName || name === base;
    if (!upstream && base && !isBase) {
      const c = git(root, ["rev-list", "--count", `${base}..${name}`]);
      ahead = c.ok ? Number(c.out.trim()) || 0 : 0;
    }
    const lastAt = Number(ct) * 1000;
    const isMerged = !isBase && merged.has(name);
    const stale = now - lastAt > STALE_DAYS * DAY;
    const advice: string[] = [];
    if (isMerged) advice.push("합쳐졌으니 지워도 됩니다");
    if (gone) advice.push("원격에서 사라진 브랜치");
    if (upstream && !gone && ahead) advice.push(`푸시 안 한 커밋 ${ahead}개`);
    if (!upstream && !isMerged && !isBase) advice.push(ahead ? `원격에 없는 브랜치 · 푸시 안 한 커밋 ${ahead}개` : "원격에 없는 브랜치");
    if (behind) advice.push(`원격보다 ${behind}개 뒤처짐`);
    if (stale && !isMerged) advice.push(`${STALE_DAYS}일 넘게 손대지 않음`);
    rows.push({ name, kind: "local", current: isCurrent, upstream: upstream || null, ahead, behind, gone, merged: isMerged, stale, lastAt, lastSubject: (subject ?? "").slice(0, 120), advice, canDelete: isMerged && !isCurrent && !isBase });
  }
  // Remote branches already merged into the base: leftovers someone can delete on the remote.
  const remoteRefs = git(root, ["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)%09%(committerdate:unix)%09%(contents:subject)", "refs/remotes"]);
  for (const line of remoteRefs.ok ? remoteRefs.out.split("\n") : []) {
    const [name, ct, subject] = line.split("\t");
    if (!name || name.endsWith("/HEAD") || !name.includes("/") || name === base || name.replace(/^[^/]+\//, "") === baseName) continue;
    if (!remoteMerged.has(name)) continue;
    const lastAt = Number(ct) * 1000;
    rows.push({ name, kind: "remote", current: false, upstream: null, ahead: 0, behind: 0, gone: false, merged: true, stale: now - lastAt > STALE_DAYS * DAY, lastAt, lastSubject: (subject ?? "").slice(0, 120), advice: ["원격에서 합쳐진 브랜치 · 원격에서 지워도 됩니다"], canDelete: false });
  }
  return { base, current, rows };
}

/** Deletes a local branch only when it is fully merged into the base and not checked out (`git branch -d`, never -D). */
export function deleteMergedBranch(root: string, name: string): { ok: true; name: string; sha: string } {
  const n = String(name ?? "").trim();
  if (!n || n.startsWith("-") || /[\s~^:?*[\\]|\.\.|@\{/.test(n)) throw new RunnerError("bad_request", "브랜치 이름이 잘못되었습니다");
  const sha = git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${n}`]);
  if (!sha.ok) throw new RunnerError("bad_request", `로컬 브랜치가 없습니다: ${n}`);
  const base = baseRef(root);
  if (!base) throw new RunnerError("bad_request", "기준 브랜치를 찾지 못했습니다");
  if (n === base || n === shortBase(base)) throw new RunnerError("bad_request", "기준 브랜치는 지우지 않습니다");
  const head = git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (head.ok && head.out.trim() === n) throw new RunnerError("bad_request", "지금 쓰는 브랜치는 지우지 않습니다");
  const merged = git(root, ["merge-base", "--is-ancestor", `refs/heads/${n}`, base]);
  if (!merged.ok) throw new RunnerError("bad_request", `${base}에 아직 합쳐지지 않았습니다. 지우지 않았습니다`);
  const d = git(root, ["branch", "-d", n]);
  if (!d.ok) throw new RunnerError("bad_request", `지우지 못했습니다: ${d.err.slice(0, 200)}`);
  return { ok: true, name: n, sha: sha.out.trim() };
}

// ---------- K7: tags and release notes ----------

export interface TagInfo {
  name: string;
  at: number;
  sha: string;
}

export function tagsOf(root: string, limit = 20): TagInfo[] {
  const r = git(root, ["for-each-ref", "--sort=-creatordate", `--count=${limit}`, "--format=%(refname:short)%09%(creatordate:unix)%09%(objectname)%09%(*objectname)", "refs/tags"]);
  if (!r.ok) return [];
  return r.out
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [name, ct, obj, peeled] = l.split("\t");
      return { name, at: Number(ct) * 1000, sha: peeled || obj };
    });
}

export const GROUPS: Array<{ key: string; title: string; types: string[] }> = [
  { key: "feat", title: "새 기능", types: ["feat", "feature"] },
  { key: "fix", title: "고친 것", types: ["fix", "bugfix", "hotfix"] },
  { key: "perf", title: "빨라진 것", types: ["perf"] },
  { key: "refactor", title: "구조 정리", types: ["refactor"] },
  { key: "docs", title: "문서", types: ["docs", "doc"] },
  { key: "test", title: "시험", types: ["test", "tests"] },
  { key: "chore", title: "잡일·설정", types: ["chore", "build", "ci", "style", "deps"] },
  { key: "other", title: "기타", types: [] },
];

export interface ReleaseNotes {
  from: string | null;
  to: string;
  markdown: string;
  counts: { total: number; withReport: number; withoutReport: number; byGroup: Record<string, number> };
}

const FS = "\x1f";
const RS = "\x1e";

export function releaseNotes(root: string, from: string | null, to = "HEAD"): ReleaseNotes {
  const toRef = String(to || "HEAD");
  if (!git(root, ["rev-parse", "--verify", "--quiet", toRef]).ok) throw new RunnerError("bad_request", `없는 지점입니다: ${toRef}`);
  let start = from;
  if (start && !git(root, ["rev-parse", "--verify", "--quiet", start]).ok) throw new RunnerError("bad_request", `없는 지점입니다: ${start}`);
  if (!start) {
    const prev = git(root, ["describe", "--tags", "--abbrev=0", `${toRef}^`]);
    start = prev.ok && prev.out.trim() ? prev.out.trim() : null;
  }
  const range = start ? `${start}..${toRef}` : toRef;
  const log = git(root, ["log", "--no-merges", "-n", "1000", `--format=${RS}%H${FS}%an${FS}%s${FS}%B`, range, "--", "."]);
  if (!log.ok) throw new RunnerError("bad_request", `git log 실패: ${log.err.slice(0, 200)}`);
  const byGroup = new Map<string, string[]>();
  const without: string[] = [];
  let total = 0;
  let withReport = 0;
  for (const rec of log.out.split(RS)) {
    const [sha, author, subject, body] = rec.split(FS);
    if (!sha?.trim()) continue;
    total++;
    const m = /^(\w+)(?:\(([^)]*)\))?(!)?:\s*(.+)$/.exec(subject.trim());
    const type = m ? m[1].toLowerCase() : "";
    const group = GROUPS.find((g) => g.types.includes(type)) ?? GROUPS[GROUPS.length - 1];
    const text = m ? `${m[2] ? `${m[2]}: ` : ""}${m[4]}${m[3] ? " (호환 깨짐)" : ""}` : subject.trim();
    const t = trailersOf(body ?? "");
    const rep = t.reportId ? readReport(root, t.reportId, null, t.reviewers) : null;
    const line = `- ${text} (${sha.trim().slice(0, 7)}, ${author})${rep ? ` · 보고서 "${rep.title}"` : t.reportId ? ` · 보고서 ${t.reportId}` : ""}`;
    byGroup.set(group.key, [...(byGroup.get(group.key) ?? []), line]);
    if (t.reportId) withReport++;
    else without.push(`- ${subject.trim()} (${sha.trim().slice(0, 7)}, ${author})`);
  }
  const md: string[] = [`# 릴리스 노트: ${start ?? "처음"} → ${toRef}`, "", `커밋 ${total}개 · 변경 보고서 있는 커밋 ${withReport}개`];
  for (const g of GROUPS) {
    const ls = byGroup.get(g.key);
    if (ls?.length) md.push("", `## ${g.title}`, ...ls);
  }
  if (without.length) md.push("", "## 보고서 없이 들어간 커밋", ...without);
  if (!total) md.push("", "이 사이에 들어간 커밋이 없습니다.");
  return { from: start, to: toRef, markdown: md.join("\n") + "\n", counts: { total, withReport, withoutReport: total - withReport, byGroup: Object.fromEntries([...byGroup].map(([k, v]) => [k, v.length])) } };
}

// ---------- K8: CI runs through gh ----------

export type Exec = (cmd: string, args: string[], cwd: string) => Promise<{ stdout: string; stderr?: string }>;
export interface CiDeps {
  exec?: Exec;
}

const run = promisify(execFile);
export const defaultExec: Exec = async (cmd, args, cwd) => {
  const r = await run(cmd, args, { cwd, windowsHide: true, timeout: 20_000, maxBuffer: 8 * 1024 * 1024, encoding: "utf8", env: { ...process.env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" } });
  return { stdout: r.stdout, stderr: r.stderr };
};

export interface CiRun {
  id: number;
  title: string;
  workflow: string;
  status: string;
  conclusion: string;
  branch: string;
  event: string;
  at: number;
  url: string;
  failed: boolean;
}

export type CiResult = { available: true; runs: CiRun[] } | { available: false; reason: string };

/** Whether a remote points at GitHub (gh needs one). */
export function hasGithubRemote(root: string): boolean {
  const r = git(root, ["remote", "-v"]);
  return r.ok && /github\.com[:/]/i.test(r.out);
}

function ghReason(e: unknown): string {
  const err = e as { code?: string | number; stderr?: string; message?: string };
  if (err?.code === "ENOENT") return "gh가 설치되어 있지 않습니다";
  const text = `${err?.stderr ?? ""} ${err?.message ?? ""}`;
  if (/auth login|not logged|authenticat|GH_TOKEN/i.test(text)) return "gh auth login이 필요합니다";
  if (/no git remotes|not a git repository|could not determine|none of the git remotes/i.test(text)) return "GitHub 원격이 없습니다";
  return `gh 실패: ${redactSecrets(text.trim()).slice(0, 200)}`;
}

export async function ciRuns(root: string, deps: CiDeps = {}): Promise<CiResult> {
  if (!hasGithubRemote(root)) return { available: false, reason: "GitHub 원격이 없습니다" };
  const exec = deps.exec ?? defaultExec;
  let out: string;
  try {
    out = (await exec("gh", ["run", "list", "--limit", "10", "--json", "databaseId,displayTitle,status,conclusion,headBranch,event,createdAt,url,workflowName"], root)).stdout;
  } catch (e) {
    return { available: false, reason: ghReason(e) };
  }
  let list: Array<Record<string, unknown>>;
  try {
    list = JSON.parse(out) as Array<Record<string, unknown>>;
  } catch {
    return { available: false, reason: "gh 출력을 읽지 못했습니다" };
  }
  const runs = (Array.isArray(list) ? list : []).map((r) => {
    const conclusion = String(r.conclusion ?? "");
    return {
      id: Number(r.databaseId),
      title: String(r.displayTitle ?? "").slice(0, 200),
      workflow: String(r.workflowName ?? ""),
      status: String(r.status ?? ""),
      conclusion,
      branch: String(r.headBranch ?? ""),
      event: String(r.event ?? ""),
      at: Date.parse(String(r.createdAt ?? "")) || 0,
      url: String(r.url ?? ""),
      failed: ["failure", "timed_out", "startup_failure", "action_required"].includes(conclusion),
    };
  });
  return { available: true, runs };
}

export const FAIL_LINES = 80;

export async function ciFailure(root: string, runId: number | string, deps: CiDeps = {}): Promise<{ available: true; id: number; log: string } | { available: false; reason: string }> {
  const id = String(runId);
  if (!/^\d{1,20}$/.test(id)) throw new RunnerError("bad_request", "실행 번호가 잘못되었습니다");
  if (!hasGithubRemote(root)) return { available: false, reason: "GitHub 원격이 없습니다" };
  const exec = deps.exec ?? defaultExec;
  try {
    const out = (await exec("gh", ["run", "view", id, "--log-failed"], root)).stdout;
    const lines = out.replace(/\r/g, "").split("\n");
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    return { available: true, id: Number(id), log: redactSecrets(lines.slice(-FAIL_LINES).join("\n")) };
  } catch (e) {
    return { available: false, reason: ghReason(e) };
  }
}
