import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { ChangeReport, ReportCrossCheck, ReportFileExplain, ReportFinding, ReportLogEntry, ReportReview, ReportRisk, ReportStatus, ReportVerdict } from "./protocol.js";
import type { Brain } from "./supervisor/brain.js";
import { RunnerError } from "./errors.js";
import { redactSecrets } from "./security.js";
import { approvalsNeeded, readPolicy, type GovernancePolicy } from "./governance.js";
import { checkFreshness, commitSnapshot, git, headCommit, requireRepo, snapshotDiff, takeSnapshot } from "./snapshot.js";

/**
 * 변경 보고서: when people and AIs work on the same code, the main AI takes the changed files, pins them
 * in a snapshot (git as scratch store), checks them against the whole repository, draws each changed
 * hunk as a code capture, explains what changed and why, and writes one responsive HTML page. Teammates
 * read it and agree, object, comment or just log that they read it. The change is committed only when
 * enough people other than its author agreed, and only if the files on disk are still the ones they read.
 *
 * Everything is kept inside the project (`.devhub/reports/<id>/` + `log.jsonl`) and is committed with
 * the change, so the record travels with the code.
 */

export const REPORTS_DIR = path.join(".devhub", "reports");
const DIFF_CAP_PER_FILE = 6000;
const DIFF_CAP_TOTAL = 26_000;
const MAX_CAPTURES = 40;
const MAX_HUNK_LINES = 60;

// ---------- unified diff ----------

export interface DiffLine {
  t: " " | "+" | "-";
  text: string;
  o: number | null;
  n: number | null;
}
export interface DiffHunk {
  header: string;
  lines: DiffLine[];
}
export interface FileDiff {
  path: string;
  status: "added" | "modified" | "deleted";
  binary: boolean;
  insertions: number;
  deletions: number;
  hunks: DiffHunk[];
  raw: string;
}

export function parseUnifiedDiff(text: string): FileDiff[] {
  const files: FileDiff[] = [];
  let cur: FileDiff | null = null;
  let hunk: DiffHunk | null = null;
  let o = 0;
  let n = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const m = / b\/(.*)$/.exec(line);
      cur = { path: (m?.[1] ?? "").replace(/^"|"$/g, ""), status: "modified", binary: false, insertions: 0, deletions: 0, hunks: [], raw: "" };
      files.push(cur);
      hunk = null;
      cur.raw += `${line}\n`;
      continue;
    }
    if (!cur) continue;
    cur.raw += `${line}\n`;
    if (line.startsWith("new file mode")) cur.status = "added";
    else if (line.startsWith("deleted file mode")) cur.status = "deleted";
    else if (line.startsWith("Binary files ")) cur.binary = true;
    else if (line.startsWith("@@")) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
      o = Number(m?.[1] ?? 0);
      n = Number(m?.[2] ?? 0);
      hunk = { header: line, lines: [] };
      cur.hunks.push(hunk);
    } else if (hunk && (line.startsWith("+") || line.startsWith("-") || line.startsWith(" "))) {
      if (line.startsWith("+++ ") || line.startsWith("--- ")) {
        if (!hunk.lines.length) continue;
      }
      const t = line[0] as DiffLine["t"];
      if (t === "+") {
        hunk.lines.push({ t, text: line.slice(1), o: null, n: n++ });
        cur.insertions += 1;
      } else if (t === "-") {
        hunk.lines.push({ t, text: line.slice(1), o: o++, n: null });
        cur.deletions += 1;
      } else hunk.lines.push({ t, text: line.slice(1), o: o++, n: n++ });
    }
  }
  return files;
}

// ---------- names the change touches ----------

const DECL = /\b(?:function|class|interface|type|enum|def|fn|func|struct|trait|const|let|var|val|async function)\s+\*?\s*([A-Za-z_$][\w$]*)/g;
const COMMON = new Set(["the", "and", "for", "not", "this", "that", "data", "value", "result", "error", "err", "res", "req", "item", "items", "list", "args", "opts", "options", "props", "self", "ctx", "out", "tmp", "key", "val", "len", "idx", "obj", "str", "num", "main", "init", "test", "name", "type", "text"]);

export function declaredNames(lines: string[]): Set<string> {
  const out = new Set<string>();
  for (const l of lines) {
    DECL.lastIndex = 0;
    for (let m = DECL.exec(l); m; m = DECL.exec(l)) {
      const name = m[1];
      if (name.length >= 3 && !COMMON.has(name.toLowerCase())) out.add(name);
    }
  }
  return out;
}

export function changedNames(files: FileDiff[]): Array<{ name: string; change: "added" | "removed" | "changed" }> {
  const added = declaredNames(files.flatMap((f) => f.hunks.flatMap((h) => h.lines.filter((l) => l.t === "+").map((l) => l.text))));
  const removed = declaredNames(files.flatMap((f) => f.hunks.flatMap((h) => h.lines.filter((l) => l.t === "-").map((l) => l.text))));
  const out: Array<{ name: string; change: "added" | "removed" | "changed" }> = [];
  for (const r of removed) out.push({ name: r, change: added.has(r) ? "changed" : "removed" });
  for (const a of added) if (!removed.has(a)) out.push({ name: a, change: "added" });
  const rank = { removed: 0, changed: 1, added: 2 } as const;
  return out.sort((a, b) => rank[a.change] - rank[b.change]).slice(0, 14);
}

function grepFiles(root: string, commit: string, word: string, extra: string[] = []): string[] {
  const r = git(root, ["grep", "-l", "-w", "-F", "-e", word, commit, "--", ...extra]);
  if (!r.ok) return [];
  return [
    ...new Set(
      r.out
        .split(/\r?\n/)
        .filter(Boolean)
        .map((l) => l.slice(commit.length + 1).replace(/\\/g, "/")),
    ),
  ];
}

const CODE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|cs|dart|rb|php|c|cc|cpp|h|hpp|swift|vue|svelte)$/i;
const TEST_PATH = /(^|\/)(tests?|__tests__|spec)(\/|$)|[._-](test|spec)\.[a-z]+$/i;

export function crossCheck(root: string, snap: { commit: string; base: string }, files: FileDiff[], author: string, ctx: { skills?: Array<{ name: string; description: string }>; openReports?: Array<{ id: string; paths: string[] }> } = {}): ReportCrossCheck {
  const paths = files.map((f) => f.path);
  const symbols = changedNames(files).map((s) => {
    const used = grepFiles(root, snap.commit, s.name);
    // For a name that is still declared, the file declaring it is not "elsewhere"; a caller in the same change still is.
    const own = s.change === "removed" ? [] : files.filter((f) => declaredNames(f.hunks.flatMap((h) => h.lines.filter((l) => l.t === "+").map((l) => l.text))).has(s.name)).map((f) => f.path);
    return { ...s, usedIn: used.filter((p) => !own.includes(p)).slice(0, 8) };
  });
  const tests = new Set<string>();
  for (const f of files) {
    if (!CODE_EXT.test(f.path) || TEST_PATH.test(f.path)) continue;
    const base = path.posix.basename(f.path).replace(/\.[^.]+$/, "");
    if (base.length < 3 || base === "index") continue;
    for (const t of grepFiles(root, snap.commit, base, ["*test*", "*spec*"])) if (TEST_PATH.test(t)) tests.add(t);
  }
  for (const f of files) if (TEST_PATH.test(f.path) && f.status !== "deleted") tests.add(f.path);
  const counts = new Map<string, number>();
  const log = git(root, ["log", "-n", "120", "--format=%an", snap.base, "--", ...paths.slice(0, 80)]);
  for (const name of log.out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
    if (name.toLowerCase() === author.trim().toLowerCase()) continue;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const reviewers = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name, commits]) => ({ name, commits }));
  const words = new Set(paths.flatMap((p) => p.toLowerCase().split(/[^a-z0-9가-힣]+/)).filter((w) => w.length >= 3));
  const skills = (ctx.skills ?? []).filter((s) => [...words].some((w) => `${s.name} ${s.description}`.toLowerCase().includes(w))).map((s) => s.name).slice(0, 5);
  const overlaps = (ctx.openReports ?? []).map((r) => ({ report: r.id, files: r.paths.filter((p) => paths.includes(p)) })).filter((o) => o.files.length);
  return { symbols, tests: [...tests].slice(0, 12), reviewers, skills, overlaps };
}

export function findingsOf(files: FileDiff[], cc: ReportCrossCheck, policy: GovernancePolicy): { findings: ReportFinding[]; needed: number } {
  const out: ReportFinding[] = [];
  for (const f of files) {
    for (const h of f.hunks)
      for (const l of h.lines)
        if (l.t === "+" && redactSecrets(l.text) !== l.text) {
          out.push({ level: "high", kind: "secret", text: `비밀값처럼 보이는 값이 새로 들어갔습니다 (${l.n}번째 줄)`, file: f.path, blocks: policy.blockSecrets });
          break;
        }
    if (f.status === "deleted") out.push({ level: "mid", kind: "big-delete", text: "파일을 지웠습니다", file: f.path });
    else if (f.deletions >= 300) out.push({ level: "mid", kind: "big-delete", text: `${f.deletions}줄을 지웠습니다`, file: f.path });
  }
  for (const s of cc.symbols)
    if (s.change === "removed" && s.usedIn.length)
      out.push({ level: "high", kind: "dangling", text: `지운 이름 ${s.name}을 아직 ${s.usedIn.slice(0, 3).join(", ")}${s.usedIn.length > 3 ? ` 외 ${s.usedIn.length - 3}곳` : ""}에서 씁니다`, blocks: policy.blockDanglingRefs });
  const { needed, protectedHits } = approvalsNeeded(policy, files.map((f) => f.path));
  for (const h of protectedHits) out.push({ level: "mid", kind: "protected", text: `보호 경로(${h.rule})라 ${policy.protectedApprovals}명이 동의해야 합니다`, file: h.file });
  const code = files.filter((f) => CODE_EXT.test(f.path) && !TEST_PATH.test(f.path) && f.status !== "deleted");
  if (code.length && !files.some((f) => TEST_PATH.test(f.path)) && !cc.tests.length) out.push({ level: "low", kind: "no-tests", text: "코드를 바꿨지만 고치거나 확인할 시험이 보이지 않습니다" });
  for (const o of cc.overlaps) out.push({ level: "mid", kind: "overlap", text: `열린 보고서 ${o.report}도 같은 파일(${o.files.slice(0, 3).join(", ")})을 바꿉니다` });
  return { findings: out, needed };
}

export function riskOf(findings: ReportFinding[]): ReportRisk {
  if (findings.some((f) => f.level === "high")) return "high";
  if (findings.some((f) => f.level === "mid")) return "mid";
  return "low";
}

// ---------- code captures ----------

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const wide = (ch: string) => /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(ch);
const MAX_COLS = 110;

function clip(text: string): { s: string; cols: number } {
  let cols = 0;
  let s = "";
  for (const ch of text.replace(/\t/g, "  ")) {
    const w = wide(ch) ? 2 : 1;
    if (cols + w > MAX_COLS) return { s: `${s}…`, cols: cols + 1 };
    s += ch;
    cols += w;
  }
  return { s, cols };
}

/** One hunk drawn as an SVG image: file name, line numbers on both sides, added and removed lines marked. */
export function captureSvg(file: string, hunk: DiffHunk): string {
  const lines = hunk.lines.slice(0, MAX_HUNK_LINES);
  const more = hunk.lines.length - lines.length;
  const LH = 19;
  const CW = 7.8;
  const top = 34;
  const gutter = 92;
  const rows = lines.map((l) => ({ ...l, ...clip(redactSecrets(l.text)) }));
  const cols = Math.max(40, ...rows.map((r) => r.cols));
  const width = Math.ceil(gutter + 24 + cols * CW + 16);
  const height = top + (rows.length + (more > 0 ? 1 : 0)) * LH + 12;
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(file)} 바뀐 부분">`);
  out.push(`<rect width="100%" height="100%" rx="8" fill="#0b0d10"/>`);
  out.push(`<rect width="100%" height="26" rx="8" fill="#181c23"/><rect y="18" width="100%" height="8" fill="#181c23"/>`);
  out.push(`<text x="12" y="17" font-family="ui-monospace,Consolas,Menlo,monospace" font-size="12" fill="#e6e8eb">${esc(clip(file).s)}</text>`);
  out.push(`<text x="${width - 12}" y="17" text-anchor="end" font-family="ui-monospace,Consolas,Menlo,monospace" font-size="11" fill="#8b93a1">${esc(clip(hunk.header.replace(/^(@@[^@]*@@).*$/, "$1")).s)}</text>`);
  rows.forEach((r, i) => {
    const y = top + i * LH;
    if (r.t !== " ") out.push(`<rect x="0" y="${y - 14}" width="${width}" height="${LH}" fill="${r.t === "+" ? "#4ade80" : "#f87171"}" fill-opacity="0.12"/>`);
    out.push(`<text x="40" y="${y}" text-anchor="end" font-family="ui-monospace,Consolas,Menlo,monospace" font-size="12" fill="#8b93a1">${r.o ?? ""}</text>`);
    out.push(`<text x="80" y="${y}" text-anchor="end" font-family="ui-monospace,Consolas,Menlo,monospace" font-size="12" fill="#8b93a1">${r.n ?? ""}</text>`);
    const sign = r.t === " " ? "" : r.t === "+" ? "+" : "−";
    out.push(`<text x="${gutter - 4}" y="${y}" font-family="ui-monospace,Consolas,Menlo,monospace" font-size="13" fill="${r.t === "+" ? "#4ade80" : r.t === "-" ? "#f87171" : "#8b93a1"}">${sign}</text>`);
    out.push(`<text x="${gutter + 10}" y="${y}" xml:space="preserve" font-family="ui-monospace,Consolas,Menlo,monospace" font-size="13" fill="#e6e8eb">${esc(r.s)}</text>`);
  });
  if (more > 0) out.push(`<text x="${gutter + 10}" y="${top + rows.length * LH}" font-family="system-ui,sans-serif" font-size="12" fill="#8b93a1">… ${more}줄 더 (보고서의 전체 변경에서 보세요)</text>`);
  out.push("</svg>");
  return out.join("\n");
}

// ---------- explanation ----------

interface Explanation {
  summary: string;
  commitMessage: string;
  files: Array<{ path: string; what: string; why: string }>;
  risks: Array<{ level: ReportRisk; text: string; file?: string }>;
}

const EXPLAIN_SYSTEM = `당신은 여러 사람과 AI가 함께 고친 코드를 팀에게 설명하는 총괄 AI입니다. 바뀐 내용(diff)과 저장소 전체와 대조한 결과를 받아, 팀원이 읽고 동의할지 정할 수 있게 설명합니다.
JSON 하나만 출력하세요(설명 없이):
{"summary":"무엇을 왜 바꿨는지 2~3문장","commitMessage":"한 줄 제목(70자 이내, 형식: type(범위): 내용)\\n\\n본문 2~4줄","files":[{"path":"...","what":"이 파일에서 바뀐 것 1~2문장","why":"왜 바꿨는지 1문장(근거가 없으면 '근거 없음')"}],"risks":[{"level":"high|mid|low","text":"검토자가 확인할 위험 한 줄","file":"..."}]}
규칙: diff에 없는 내용을 지어내지 마세요. 팀 기억(규칙)을 어긴 곳이 있으면 risks에 넣으세요. 위험이 없으면 risks는 빈 배열. 한국어 평서문.`;

export function heuristicExplain(files: FileDiff[], title: string, goal: string | null, cc: ReportCrossCheck): Explanation {
  const ins = files.reduce((n, f) => n + f.insertions, 0);
  const del = files.reduce((n, f) => n + f.deletions, 0);
  const by = (s: FileDiff["status"]) => files.filter((f) => f.status === s).length;
  const parts = [by("added") ? `추가 ${by("added")}` : "", by("modified") ? `수정 ${by("modified")}` : "", by("deleted") ? `삭제 ${by("deleted")}` : ""].filter(Boolean).join(", ");
  const names = cc.symbols.slice(0, 4).map((s) => s.name).join(", ");
  return {
    summary: `파일 ${files.length}개(${parts}), +${ins} −${del}.${names ? ` 바뀐 이름: ${names}.` : ""}${goal ? ` 목표: ${goal}` : ""}`,
    commitMessage: title ? title.slice(0, 70) : `chore: 파일 ${files.length}개 변경`,
    files: files.map((f) => {
      const own = changedNames([f]).map((s) => `${s.name}(${s.change === "added" ? "추가" : s.change === "removed" ? "삭제" : "수정"})`).slice(0, 5);
      return { path: f.path, what: `${f.status === "added" ? "새 파일" : f.status === "deleted" ? "지운 파일" : "수정"} +${f.insertions} −${f.deletions}${own.length ? ` · ${own.join(", ")}` : ""}`, why: goal ?? "근거 없음" };
    }),
    risks: [],
  };
}

function parseExplain(raw: string | null): Explanation | null {
  if (!raw) return null;
  const s = raw.indexOf("{");
  const e = raw.lastIndexOf("}");
  if (s < 0 || e <= s) return null;
  try {
    const o = JSON.parse(raw.slice(s, e + 1)) as Partial<Explanation>;
    if (typeof o.summary !== "string" || typeof o.commitMessage !== "string") return null;
    return {
      summary: o.summary.slice(0, 1200),
      commitMessage: o.commitMessage.slice(0, 1500),
      files: Array.isArray(o.files) ? o.files.filter((f) => f && typeof f.path === "string").map((f) => ({ path: f.path, what: String(f.what ?? "").slice(0, 400), why: String(f.why ?? "").slice(0, 300) })) : [],
      risks: Array.isArray(o.risks) ? o.risks.filter((r) => r && typeof r.text === "string").map((r) => ({ level: r.level === "high" || r.level === "mid" ? r.level : "low", text: r.text.slice(0, 300), file: typeof r.file === "string" ? r.file : undefined })) : [],
    };
  } catch {
    return null;
  }
}

export function explainPrompt(files: FileDiff[], ctx: { title: string; goal: string | null; note: string | null; memory: string; cc: ReportCrossCheck; findings: ReportFinding[] }): string {
  let used = 0;
  const diffs: string[] = [];
  for (const f of files) {
    if (used > DIFF_CAP_TOTAL) {
      diffs.push(`(${f.path}: 길어서 생략, +${f.insertions} −${f.deletions})`);
      continue;
    }
    const d = redactSecrets(f.binary ? `${f.path}: 바이너리` : f.raw.slice(0, DIFF_CAP_PER_FILE));
    used += d.length;
    diffs.push(d);
  }
  const cc = ctx.cc;
  return [
    `제목: ${ctx.title || "(없음)"}`,
    ctx.goal ? `목표: ${ctx.goal}` : "",
    ctx.note ? `작성자 메모: ${ctx.note}` : "",
    ctx.memory ? `팀 기억(지켜야 할 규칙):\n${ctx.memory}` : "",
    `전체 대조:\n${cc.symbols.map((s) => `- ${s.name} (${s.change}) 다른 곳에서 씀: ${s.usedIn.join(", ") || "없음"}`).join("\n") || "- 바뀐 선언 없음"}`,
    cc.tests.length ? `관련 시험: ${cc.tests.join(", ")}` : "관련 시험: 없음",
    ctx.findings.length ? `규칙 점검에서 이미 찾은 것:\n${ctx.findings.map((f) => `- [${f.level}] ${f.text}${f.file ? ` (${f.file})` : ""}`).join("\n")}` : "",
    `변경(diff):\n${diffs.join("\n")}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

// ---------- HTML ----------

const STATUS_LABEL: Record<ReportStatus, string> = { open: "검토 중", approved: "동의 받음", rejected: "반대 있음", committed: "커밋됨", superseded: "새 보고서로 바뀜" };
const RISK_LABEL: Record<ReportRisk, string> = { low: "위험 낮음", mid: "확인 필요", high: "위험 높음" };
const VERDICT_LABEL: Record<ReportVerdict, string> = { approve: "동의", reject: "반대", comment: "의견", ack: "읽음·기록" };
const when = (ms: number) => {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

export function renderReportHtml(r: ChangeReport, captures: Map<string, string>, diffs: Map<string, string>, log: ReportLogEntry[], images: Map<string, string> = new Map()): string {
  const shots = (r.previews ?? []).filter((p) => images.has(p.file));
  const previewHtml = shots.length ? `<h2>실행 화면</h2><div class="shots">${shots.map((p) => `<figure class="${p.width < 600 ? "phone" : "wide"}"><img alt="${esc(p.name)}" src="data:image/png;base64,${images.get(p.file)}"><figcaption class="muted">${esc(p.name)} · ${p.width}×${p.height}</figcaption></figure>`).join("")}</div>` : "";
  const approvals = approversOf(r).length;
  const fileNav = r.files.map((f, i) => `<a href="#f${i}"><span class="st st-${f.status}">${f.status === "added" ? "새" : f.status === "deleted" ? "삭제" : "수정"}</span>${esc(f.path)}<em>+${f.insertions} −${f.deletions}</em></a>`).join("");
  const findings = r.findings.length
    ? `<ul class="find">${r.findings.map((f) => `<li class="lv-${f.level}"><b>${RISK_LABEL[f.level]}</b>${f.blocks ? '<span class="blk">커밋 막음</span>' : ""} ${esc(f.text)}${f.file ? ` <code>${esc(f.file)}</code>` : ""}</li>`).join("")}</ul>`
    : `<p class="muted">규칙 점검에서 걸린 것이 없습니다.</p>`;
  const sym = r.crossCheck.symbols.length
    ? `<table><thead><tr><th>이름</th><th>변화</th><th>다른 곳에서 씀</th></tr></thead><tbody>${r.crossCheck.symbols.map((s) => `<tr><td><code>${esc(s.name)}</code></td><td>${s.change === "added" ? "추가" : s.change === "removed" ? "삭제" : "수정"}</td><td>${s.usedIn.length ? s.usedIn.map((u) => `<code>${esc(u)}</code>`).join(" ") : '<span class="muted">없음</span>'}</td></tr>`).join("")}</tbody></table>`
    : `<p class="muted">바뀐 선언이 없습니다.</p>`;
  const files = r.files
    .map((f, i) => {
      const caps = f.captures.map((c) => `<figure>${captures.get(c) ?? ""}<figcaption>${esc(c)}</figcaption></figure>`).join("");
      const d = diffs.get(f.path);
      return `<section class="file" id="f${i}"><h3><span class="st st-${f.status}">${f.status === "added" ? "새 파일" : f.status === "deleted" ? "삭제" : "수정"}</span> <code>${esc(f.path)}</code> <em>+${f.insertions} −${f.deletions}</em></h3>
<p><b>무엇</b> ${esc(f.what)}</p><p><b>왜</b> ${esc(f.why)}</p>
${f.binary ? '<p class="muted">바이너리 파일이라 그림이 없습니다.</p>' : caps || '<p class="muted">그릴 줄이 없습니다.</p>'}
${d ? `<details><summary>전체 변경 보기</summary><pre>${esc(redactSecrets(d))}</pre></details>` : ""}</section>`;
    })
    .join("\n");
  const reviews = r.reviews.length
    ? `<ul class="rev">${r.reviews.map((v) => `<li><b class="vd vd-${v.verdict}">${VERDICT_LABEL[v.verdict]}</b> ${esc(v.by)}${v.kind === "ai" ? " (AI)" : ""} <span class="muted">${when(v.at)}${v.commit !== r.snapshot.commit ? " · 이전 스냅샷" : ""}</span>${v.note ? `<div>${esc(v.note)}</div>` : ""}</li>`).join("")}</ul>`
    : `<p class="muted">아직 아무도 읽지 않았습니다.</p>`;
  const logRows = log
    .filter((l) => l.report === r.id)
    .map((l) => `<tr><td>${when(l.at)}</td><td>${esc(l.by)}</td><td>${esc(l.event === "review" && l.verdict ? VERDICT_LABEL[l.verdict] : l.event)}</td><td>${esc(l.note ?? l.commit ?? "")}</td></tr>`)
    .join("");
  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>변경 보고서 · ${esc(r.title)}</title>
<style>
:root{color-scheme:dark;--bg:#0b0d10;--s1:#12151a;--s2:#181c23;--bd:#262b34;--fg:#e6e8eb;--mu:#8b93a1;--ac:#7c9cff;--ok:#4ade80;--wa:#fbbf24;--da:#f87171}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.6 system-ui,-apple-system,"Segoe UI","Apple SD Gothic Neo","Malgun Gothic",sans-serif}
code,pre{font-family:ui-monospace,Consolas,Menlo,monospace;font-size:12.5px}code{background:var(--s2);padding:1px 5px;border-radius:4px;word-break:break-all}
header{padding:16px;border-bottom:1px solid var(--bd);background:var(--s1)}h1{font-size:17px;margin:0 0 6px;font-weight:600}h2{font-size:14px;margin:22px 0 8px;font-weight:600}h3{font-size:14px;margin:0 0 8px;font-weight:600}
.meta{color:var(--mu);font-size:12px;display:flex;flex-wrap:wrap;gap:4px 12px}.badge{display:inline-block;border:1px solid var(--bd);border-radius:999px;padding:1px 9px;font-size:12px;margin-right:6px}
.b-open{color:var(--wa);border-color:#fbbf2499}.b-approved{color:var(--ok);border-color:#4ade8099}.b-rejected{color:var(--da);border-color:#f8717199}.b-committed{color:var(--ac);border-color:#7c9cff99}.b-superseded{color:var(--mu)}
.r-high{color:var(--da);border-color:#f8717199}.r-mid{color:var(--wa);border-color:#fbbf2499}.r-low{color:var(--ok);border-color:#4ade8099}
.wrap{display:grid;grid-template-columns:1fr;gap:0}nav{padding:10px 16px;border-bottom:1px solid var(--bd);display:flex;flex-direction:column;gap:2px;font-size:12px}
nav a{color:var(--fg);text-decoration:none;display:flex;gap:6px;align-items:baseline;padding:4px 0;word-break:break-all}nav a em{margin-left:auto;color:var(--mu);font-style:normal;white-space:nowrap}
main{padding:4px 16px 40px;min-width:0}.muted{color:var(--mu)}.box{background:var(--s1);border:1px solid var(--bd);border-radius:10px;padding:12px 14px}
.st{font-size:11px;border:1px solid var(--bd);border-radius:4px;padding:0 5px;color:var(--mu);white-space:nowrap}.st-added{color:var(--ok)}.st-deleted{color:var(--da)}
ul.find,ul.rev{list-style:none;padding:0;margin:0;display:flex;flex-direction:column;gap:6px}ul.find li{border-left:3px solid var(--bd);padding:2px 0 2px 10px}
.lv-high{border-color:var(--da)!important}.lv-high b{color:var(--da)}.lv-mid{border-color:var(--wa)!important}.lv-mid b{color:var(--wa)}.lv-low b{color:var(--ok)}.blk{font-size:11px;color:var(--da);border:1px solid #f8717199;border-radius:4px;padding:0 4px;margin-left:4px}
.vd-approve{color:var(--ok)}.vd-reject{color:var(--da)}.vd-comment{color:var(--ac)}.vd-ack{color:var(--mu)}
table{border-collapse:collapse;width:100%;font-size:12.5px;display:block;overflow-x:auto}th,td{border-bottom:1px solid var(--bd);text-align:left;padding:5px 8px;vertical-align:top}th{color:var(--mu);font-weight:500}
.file{border:1px solid var(--bd);border-radius:10px;padding:12px 14px;margin:12px 0;background:var(--s1)}.file h3 em{color:var(--mu);font-style:normal;font-weight:400;font-size:12px}
figure{margin:10px 0;overflow-x:auto;-webkit-overflow-scrolling:touch}figure svg{display:block;max-width:none}figcaption{font-size:11px;color:var(--mu);margin-top:2px}
details summary{cursor:pointer;color:var(--ac);font-size:12.5px;margin-top:6px}pre{background:var(--bg);border:1px solid var(--bd);border-radius:8px;padding:10px;overflow-x:auto;max-height:480px}
.appr{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.bar{flex:1;min-width:120px;height:6px;background:var(--s2);border-radius:3px;overflow:hidden}.bar i{display:block;height:100%;background:var(--ok)}
.msg{white-space:pre-wrap;background:var(--bg);border:1px solid var(--bd);border-radius:8px;padding:10px;font-family:ui-monospace,Consolas,monospace;font-size:12.5px}
@media (min-width:900px){.wrap{grid-template-columns:280px 1fr}nav{position:sticky;top:0;height:100vh;overflow-y:auto;border-bottom:0;border-right:1px solid var(--bd);padding:14px}header{padding:20px 24px}main{padding:8px 28px 48px}}
.shots{display:flex;flex-wrap:wrap;gap:12px;align-items:flex-start}.shots .wide{flex:1 1 420px;max-width:860px}.shots .phone{flex:0 1 240px;min-width:180px}.shots figure{margin:0;background:var(--s1);border:1px solid var(--bd);border-radius:8px;padding:8px}.shots img{display:block;width:100%;height:auto;border-radius:4px}.shots figcaption{font-size:12px;margin-top:6px}
@media print{:root{color-scheme:light;--bg:#fff;--s1:#fff;--s2:#f3f4f6;--fg:#111;--mu:#555;--bd:#ddd}nav{display:none}.wrap{grid-template-columns:1fr}details{display:none}}
</style></head>
<body>
<header>
<h1>${esc(r.title)}</h1>
<div><span class="badge b-${r.status}">${STATUS_LABEL[r.status]}</span><span class="badge r-${r.risk}">${RISK_LABEL[r.risk]}</span></div>
<div class="meta"><span>작성 ${esc(r.author)}</span>${r.owner ? `<span>책임자 ${esc(r.owner)}</span>` : ""}<span>${when(r.createdAt)}</span><span>브랜치 <code>${esc(r.branch)}</code></span><span>스냅샷 <code>${r.snapshot.commit.slice(0, 10)}</code></span><span>파일 ${r.files.length}개 +${r.insertions} −${r.deletions}</span>${r.source.sessionName ? `<span>세션 ${esc(r.source.sessionName)}</span>` : ""}<span>보고서 ${esc(r.id)}</span></div>
</header>
<div class="wrap">
<nav aria-label="바뀐 파일">${fileNav}</nav>
<main>
<h2>요약</h2><div class="box"><p style="margin:0">${esc(r.summary)}</p>${r.source.goal ? `<p class="muted" style="margin:6px 0 0">목표: ${esc(r.source.goal)}</p>` : ""}${r.source.note ? `<p class="muted" style="margin:6px 0 0">메모: ${esc(r.source.note)}</p>` : ""}<p class="muted" style="margin:6px 0 0">설명: ${r.explainedBy === "brain" ? "총괄 AI가 diff를 읽고 씀" : "규칙으로 씀(판단 엔진 없음)"}</p></div>
<h2>동의</h2><div class="box"><div class="appr"><span>${approvals} / ${r.requiredApprovals}명 동의</span><span class="bar"><i style="width:${r.requiredApprovals ? Math.min(100, (approvals / r.requiredApprovals) * 100) : 100}%"></i></span></div>${r.committed ? `<p>커밋 <code>${r.committed.sha.slice(0, 10)}</code> · ${esc(r.committed.by)} · ${when(r.committed.at)}</p>` : ""}${reviews}<p class="muted" style="margin:8px 0 0;font-size:12px">작성자는 자기 보고서에 동의할 수 없습니다. AI는 의견과 기록만 남깁니다. 동의·반대는 DevHub 관제 화면의 "변경 보고서"에서 합니다.</p></div>
<h2>규칙 점검</h2>${findings}
<h2>전체 대조</h2>${sym}
${r.crossCheck.tests.length ? `<p>돌려 볼 시험: ${r.crossCheck.tests.map((t) => `<code>${esc(t)}</code>`).join(" ")}</p>` : ""}
${r.crossCheck.reviewers.length ? `<p>이 파일들을 자주 고친 사람(검토 추천): ${r.crossCheck.reviewers.map((v) => `${esc(v.name)} <span class="muted">(${v.commits})</span>`).join(", ")}</p>` : ""}
${r.crossCheck.skills.length ? `<p>관련 공유 스킬: ${r.crossCheck.skills.map((s) => `<code>${esc(s)}</code>`).join(" ")}</p>` : ""}
${previewHtml}
<h2>커밋 메시지</h2><div class="msg">${esc(r.commitMessage)}</div>
<h2>바뀐 파일</h2>
${files}
<h2>기록</h2>${logRows ? `<table><thead><tr><th>시각</th><th>누가</th><th>무엇</th><th>메모</th></tr></thead><tbody>${logRows}</tbody></table>` : '<p class="muted">기록 없음</p>'}
</main></div></body></html>`;
}

// ---------- rules ----------

const samePerson = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Latest verdict per person on the current snapshot. */
function latestVerdicts(r: ChangeReport): Map<string, ReportReview> {
  const out = new Map<string, ReportReview>();
  for (const v of r.reviews) {
    if (v.kind !== "person" || v.commit !== r.snapshot.commit) continue;
    if (v.verdict !== "approve" && v.verdict !== "reject") continue;
    out.set(v.by.trim().toLowerCase(), v);
  }
  return out;
}

export function approversOf(r: ChangeReport): string[] {
  return [...latestVerdicts(r).values()].filter((v) => v.verdict === "approve" && !samePerson(v.by, r.author)).map((v) => v.by);
}

export function statusOf(r: ChangeReport): ReportStatus {
  if (r.committed) return "committed";
  if (r.supersededBy) return "superseded";
  if ([...latestVerdicts(r).values()].some((v) => v.verdict === "reject")) return "rejected";
  return approversOf(r).length >= r.requiredApprovals ? "approved" : "open";
}

// ---------- store ----------

export interface ReportContext {
  brain: Brain | null;
  memory?: (root: string) => string;
  skills?: (root: string) => Array<{ name: string; description: string }>;
  onChange?: (r: ChangeReport) => void;
  /** Saver mode: explain with rules, not the engine. */
  saver?: () => boolean;
  /** Project knowledge for the explanation (decisions and docs about the changed area). */
  knowledge?: (root: string, query: string) => string;
}

export interface CreateReportInput {
  cwd: string;
  paths?: string[] | null;
  title?: string | null;
  note?: string | null;
  author: string;
  source?: ChangeReport["source"];
  /** The person answerable when the author is an AI. */
  owner?: string | null;
}

export class ReportStore {
  /** Signs a commit made from a report (runner/src/identity.ts): returns the trailer line, or null. Set by the runner. */
  stamp: ((root: string, r: ChangeReport, by: string) => string | null) | null = null;
  constructor(private ctx: ReportContext) {}

  dir(root: string): string {
    return path.join(root, REPORTS_DIR);
  }

  private file(root: string, id: string): string {
    if (!/^r-[A-Za-z0-9-]{1,40}$/.test(id)) throw new RunnerError("bad_request", "보고서 id가 올바르지 않습니다");
    return path.join(this.dir(root), id, "report.json");
  }

  log(root: string): ReportLogEntry[] {
    try {
      return fs
        .readFileSync(path.join(this.dir(root), "log.jsonl"), "utf8")
        .split(/\r?\n/)
        .filter(Boolean)
        .map((l) => JSON.parse(l) as ReportLogEntry);
    } catch {
      return [];
    }
  }

  private appendLog(root: string, e: ReportLogEntry): void {
    fs.mkdirSync(this.dir(root), { recursive: true });
    fs.appendFileSync(path.join(this.dir(root), "log.jsonl"), `${JSON.stringify(e)}\n`, "utf8");
  }

  list(root: string): ChangeReport[] {
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.dir(root)).filter((n) => n.startsWith("r-"));
    } catch {
      return [];
    }
    const out: ChangeReport[] = [];
    for (const n of names) {
      try {
        out.push(this.read(root, n));
      } catch {
        /* a broken folder is skipped */
      }
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  }

  private read(root: string, id: string): ChangeReport {
    let r: ChangeReport;
    try {
      r = JSON.parse(fs.readFileSync(this.file(root, id), "utf8")) as ChangeReport;
    } catch {
      throw new RunnerError("not_found", `보고서 ${id} 없음`);
    }
    r.root = root;
    r.status = statusOf(r);
    return r;
  }

  get(root: string, id: string, fresh = true): ChangeReport {
    const r = this.read(root, id);
    if (fresh && (r.status === "open" || r.status === "approved" || r.status === "rejected")) {
      try {
        const f = checkFreshness(root, r.snapshot, r.files.map((x) => x.path));
        r.freshness = { ...f, at: Date.now() };
      } catch {
        r.freshness = null;
      }
    }
    return r;
  }

  html(root: string, id: string): string {
    const p = path.join(this.dir(root), id, "index.html");
    this.file(root, id);
    try {
      return fs.readFileSync(p, "utf8");
    } catch {
      throw new RunnerError("not_found", `보고서 ${id}의 화면이 없습니다`);
    }
  }

  private save(root: string, r: ChangeReport, captures?: Map<string, string>, diffs?: Map<string, string>): void {
    const folder = path.join(this.dir(root), r.id);
    fs.mkdirSync(path.join(folder, "captures"), { recursive: true });
    r.status = statusOf(r);
    const { freshness: _f, ...stored } = r;
    fs.writeFileSync(path.join(folder, "report.json"), `${JSON.stringify({ ...stored, root: "." }, null, 2)}\n`, "utf8");
    if (captures) for (const [name, svg] of captures) fs.writeFileSync(path.join(folder, "captures", name), svg, "utf8");
    const caps = captures ?? this.readCaptures(folder, r);
    const ds = diffs ?? this.readDiffs(folder);
    if (diffs) fs.writeFileSync(path.join(folder, "changes.diff"), [...diffs.values()].join(""), "utf8");
    const images = new Map<string, string>();
    for (const p of r.previews ?? []) {
      try {
        images.set(p.file, fs.readFileSync(path.join(folder, "preview", p.file)).toString("base64"));
      } catch {
        /* missing shot: left out of the page */
      }
    }
    fs.writeFileSync(path.join(folder, "index.html"), renderReportHtml(r, caps, ds, this.log(root), images), "utf8");
    this.ctx.onChange?.(r);
  }

  private readCaptures(folder: string, r: ChangeReport): Map<string, string> {
    const out = new Map<string, string>();
    for (const f of r.files)
      for (const c of f.captures) {
        try {
          out.set(c, fs.readFileSync(path.join(folder, "captures", c), "utf8"));
        } catch {
          /* missing capture: the page shows the name only */
        }
      }
    return out;
  }

  private readDiffs(folder: string): Map<string, string> {
    try {
      return new Map(parseUnifiedDiff(fs.readFileSync(path.join(folder, "changes.diff"), "utf8")).map((f) => [f.path, f.raw]));
    } catch {
      return new Map();
    }
  }

  async create(input: CreateReportInput): Promise<ChangeReport> {
    const root = requireRepo(input.cwd);
    const title = (input.title ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
    const snap = takeSnapshot(root, { paths: input.paths, message: title || "변경 보고서", author: input.author, cwd: input.cwd });
    const files = parseUnifiedDiff(snapshotDiff(root, snap));
    const open = this.list(root).filter((r) => r.status === "open" || r.status === "approved");
    const cc = crossCheck(root, snap, files, input.author, { skills: this.ctx.skills?.(root), openReports: open.map((r) => ({ id: r.id, paths: r.files.map((f) => f.path) })) });
    const policy = readPolicy(root);
    const { findings, needed } = findingsOf(files, cc, policy);
    const goal = input.source?.goal ?? null;
    let ex: Explanation | null = null;
    if (this.ctx.brain && this.ctx.brain.kind !== "heuristic" && !this.ctx.saver?.()) {
      const prompt = explainPrompt(files, { title, goal, note: input.note ?? null, memory: [this.ctx.memory?.(root) ?? "", this.ctx.knowledge?.(root, [title, input.note ?? "", ...files.map((f) => f.path)].join(" ")) ?? ""].filter(Boolean).join("\n\n"), cc, findings });
      ex = parseExplain(await this.ctx.brain.complete(EXPLAIN_SYSTEM, [{ role: "user", content: prompt }]).catch(() => null));
    }
    const explainedBy = ex ? "brain" : "heuristic";
    const base = heuristicExplain(files, title, goal, cc);
    const e = ex ?? base;
    for (const risk of e.risks) findings.push({ level: risk.level, kind: "ai", text: risk.text, file: risk.file });
    const id = `r-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${randomUUID().slice(0, 6)}`;
    const captures = new Map<string, string>();
    const explained: ReportFileExplain[] = files.map((f, fi) => {
      const names: string[] = [];
      if (!f.binary)
        f.hunks.forEach((h, hi) => {
          if (captures.size >= MAX_CAPTURES || hi >= 6) return;
          const name = `${String(fi + 1).padStart(2, "0")}-${hi + 1}.svg`;
          captures.set(name, captureSvg(f.path, h));
          names.push(name);
        });
      const x = e.files.find((y) => y.path === f.path) ?? base.files[fi];
      return { path: f.path, status: f.status, insertions: f.insertions, deletions: f.deletions, what: x?.what ?? "", why: x?.why ?? "", captures: names, binary: f.binary };
    });
    const branch = git(root, ["rev-parse", "--abbrev-ref", "HEAD"]).out.trim() || "HEAD";
    const r: ChangeReport = {
      id,
      root,
      title: title || e.commitMessage.split("\n")[0].slice(0, 120),
      author: input.author,
      owner: input.owner ?? null,
      createdAt: Date.now(),
      source: input.source ?? { kind: "human", note: input.note ?? null },
      snapshot: { id: snap.id, ref: snap.ref, commit: snap.commit, base: snap.base },
      branch,
      files: explained,
      insertions: files.reduce((n, f) => n + f.insertions, 0),
      deletions: files.reduce((n, f) => n + f.deletions, 0),
      summary: e.summary,
      commitMessage: e.commitMessage,
      explainedBy,
      risk: riskOf(findings),
      findings,
      crossCheck: cc,
      requiredApprovals: needed,
      reviews: [],
      status: "open",
      committed: null,
      supersededBy: null,
    };
    if (input.note && r.source.note === undefined) r.source.note = input.note;
    this.appendLog(root, { at: r.createdAt, report: id, event: "created", by: input.author, note: `${r.files.length}개 파일 · ${snap.commit.slice(0, 10)}` });
    this.save(root, r, captures, new Map(files.map((f) => [f.path, f.raw])));
    return this.get(root, id);
  }

  review(root: string, id: string, v: { by: string; kind: "person" | "ai"; verdict: ReportVerdict; note?: string | null }): ChangeReport {
    const r = this.read(root, id);
    if (r.status === "committed" || r.status === "superseded") throw new RunnerError("bad_request", `이미 ${STATUS_LABEL[r.status]} 보고서입니다`);
    const by = v.by.replace(/\s+/g, " ").trim().slice(0, 60) || "알 수 없음";
    if (v.kind === "ai" && (v.verdict === "approve" || v.verdict === "reject")) throw new RunnerError("bad_request", "AI는 동의·반대를 할 수 없습니다. 의견(comment)이나 기록(ack)을 남기세요");
    if (v.verdict === "approve" && samePerson(by, r.author)) throw new RunnerError("bad_request", "작성자는 자기 보고서에 동의할 수 없습니다. 다른 사람이 읽고 동의해야 합니다");
    if (v.verdict === "approve" && r.owner && samePerson(by, r.owner) && !readPolicy(root).aiOwnerCanApprove) throw new RunnerError("bad_request", `${r.owner}님이 맡긴 AI의 변경이라 다른 사람이 동의해야 합니다(저장소 규칙: AI 책임자 자기 동의 금지)`);
    const note = redactSecrets((v.note ?? "").trim()).slice(0, 2000);
    if (v.verdict === "reject" && !note) throw new RunnerError("bad_request", "반대할 때는 이유를 쓰세요");
    if (v.verdict === "approve") {
      const f = checkFreshness(root, r.snapshot, r.files.map((x) => x.path));
      if (!f.fresh) throw new RunnerError("bad_request", `읽은 내용과 지금 파일이 다릅니다(${[...f.changed, ...f.baseMoved].slice(0, 4).join(", ")}). 보고서를 다시 만든 뒤 동의하세요`);
    }
    const review: ReportReview = { by, kind: v.kind, verdict: v.verdict, note, at: Date.now(), commit: r.snapshot.commit };
    r.reviews.push(review);
    this.appendLog(root, { at: review.at, report: id, event: "review", by, verdict: v.verdict, note: note || undefined });
    this.save(root, r);
    return this.get(root, id);
  }

  /** A commit without a stamp is still a commit; the identity check will then say "도장 없음". */
  private stampLine(root: string, r: ChangeReport, by: string): string {
    try {
      const line = this.stamp?.(root, r, by);
      return line ? `${line}\n` : "";
    } catch {
      return "";
    }
  }

  /** Commit the reviewed snapshot, with the report folder and the log, onto the current branch. */
  commit(root: string, id: string, by: string, message?: string | null): ChangeReport {
    const r = this.read(root, id);
    if (r.status !== "approved") throw new RunnerError("bad_request", r.status === "open" ? `동의가 모자랍니다(${approversOf(r).length}/${r.requiredApprovals})` : `${STATUS_LABEL[r.status]} 보고서는 커밋할 수 없습니다`);
    const blocking = r.findings.filter((f) => f.blocks);
    if (blocking.length) throw new RunnerError("bad_request", `커밋을 막는 문제가 있습니다: ${blocking.map((f) => f.text).join(" / ")}`);
    const reviewers = approversOf(r);
    const body = (message ?? r.commitMessage).trim() || r.title;
    const msg = `${body}\n\nDevHub-Report: ${REPORTS_DIR.replace(/\\/g, "/")}/${id}/index.html\n${reviewers.map((n) => `Reviewed-by: ${n}`).join("\n")}\n${this.stampLine(root, r, by)}`;
    const extra = [`${REPORTS_DIR.replace(/\\/g, "/")}/${id}`, `${REPORTS_DIR.replace(/\\/g, "/")}/log.jsonl`];
    this.appendLog(root, { at: Date.now(), report: id, event: "saved", by, note: "커밋 직전 기록" });
    this.save(root, r);
    const sha = commitSnapshot(root, r.snapshot, r.files.map((f) => f.path), msg, extra);
    r.committed = { sha, at: Date.now(), by };
    this.appendLog(root, { at: r.committed.at, report: id, event: "committed", by, commit: sha });
    this.save(root, r);
    return this.get(root, id, false);
  }

  /** Make a fresh report of the same files (after they changed) and retire this one. */
  /** Attach screenshots of the running app. Does not touch approvals: the code reviewed is the same. */
  attachPreview(root: string, id: string, shots: Array<{ name: string; width: number; height: number; png: Buffer }>, by: string): ChangeReport {
    const r = this.get(root, id, false);
    const folder = path.join(this.dir(root), r.id, "preview");
    fs.rmSync(folder, { recursive: true, force: true });
    fs.mkdirSync(folder, { recursive: true });
    r.previews = shots.map((s, i) => {
      const file = `${String(i + 1).padStart(2, "0")}-${s.width}x${s.height}.png`;
      fs.writeFileSync(path.join(folder, file), s.png);
      return { name: s.name.slice(0, 60), width: s.width, height: s.height, file };
    });
    this.appendLog(root, { at: Date.now(), report: r.id, event: "saved", by, note: `실행 화면 ${shots.length}장 붙임` });
    this.save(root, r);
    return this.get(root, id);
  }

  async rebuild(root: string, id: string, author: string): Promise<ChangeReport> {
    const old = this.read(root, id);
    if (old.status === "committed") throw new RunnerError("bad_request", "이미 커밋된 보고서입니다");
    const next = await this.create({ cwd: root, paths: old.files.map((f) => f.path), title: old.title, author, note: old.source.note ?? null, source: old.source });
    old.supersededBy = next.id;
    this.appendLog(root, { at: Date.now(), report: id, event: "superseded", by: author, note: next.id });
    this.save(root, old);
    return next;
  }

  /** Short text of a repository's reports for the AIs (chat, MCP). */
  text(root: string, limit = 8): string {
    const list = this.list(root).slice(0, limit);
    if (!list.length) return `${path.basename(root)}: 보고서 없음`;
    return list
      .map((r) => `- ${r.id} [${STATUS_LABEL[r.status]} · ${RISK_LABEL[r.risk]} · 동의 ${approversOf(r).length}/${r.requiredApprovals}] ${r.title} · 파일 ${r.files.length}개 +${r.insertions} −${r.deletions} · ${r.author}`)
      .join("\n");
  }
}

export function headOf(root: string): string {
  return headCommit(root);
}
