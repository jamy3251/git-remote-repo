import fs from "node:fs";
import path from "node:path";
import type { Handoff, PulseBranch, PulseMember, PulseOverlap, TeamMember, TeamPulse } from "./protocol.js";
import { git } from "./snapshot.js";
import { listHandoffs, resolveOpen } from "./handoff.js";

/**
 * 팀 지금: what each person is doing, read only from what the team already shares (git and .devhub),
 * so it is the same picture on every member's PC and needs no one to type a status.
 *
 * - recent commits on any branch this PC knows (last 7 days): how much, where, the last subject
 * - unmerged branches (local and remote-tracking): whose they are, how far ahead, which folders
 * - change reports waiting for agreement, handoffs addressed to the person
 * - overlaps: two people's unmerged work in the same folder, the merge conflict before it happens
 *
 * Remote branches are only as fresh as the last fetch; fetch() is a separate, explicit step.
 */

export const PULSE_DAYS = 7;
const DAY = 86_400_000;
const BRANCH_DAYS = 30;
const MAX_BRANCHES = 40;
const MAX_AREAS = 3;

/** Folder two levels deep, relative to the project: "web/components", "runner/src", "(맨 위)". */
export function areaOf(file: string): string {
  const parts = file.replace(/\\/g, "/").split("/").filter(Boolean);
  if (parts.length <= 1) return "(맨 위)";
  return parts.slice(0, Math.min(2, parts.length - 1)).join("/");
}

function topAreas(files: string[], n = MAX_AREAS): string[] {
  const count = new Map<string, number>();
  for (const f of files) count.set(areaOf(f), (count.get(areaOf(f)) ?? 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n).map(([a]) => a);
}

interface Commit {
  author: string;
  at: number;
  subject: string;
  files: string[];
}

/** `git log` records with file names relative to (and limited to) the project folder. */
export function parseLog(out: string): Commit[] {
  const res: Commit[] = [];
  for (const rec of out.split("\x1e")) {
    const [head, ...rest] = rec.split("\n");
    const [an, ct, s] = head.split("\x1f");
    if (!an || !ct) continue;
    // DevHub's own records (.devhub/) are bookkeeping, not an area of the product.
    res.push({ author: an.trim(), at: Number(ct) * 1000, subject: (s ?? "").trim(), files: rest.map((l) => l.trim()).filter((f) => f && !f.startsWith(".devhub/")) });
  }
  return res;
}

const LOG_FMT = "--format=%x1e%an%x1f%ct%x1f%s";

/** The branch everything merges into: origin/HEAD, else main/master, else the checked-out branch. */
export function baseRef(root: string): string | null {
  const sym = git(root, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  if (sym.ok && sym.out.trim()) return sym.out.trim();
  for (const r of ["origin/main", "origin/master", "main", "master"]) if (git(root, ["rev-parse", "--verify", "--quiet", r]).ok) return r;
  const head = git(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
  return head.ok && head.out.trim() !== "HEAD" ? head.out.trim() : null;
}

export interface PulseInput {
  root: string;
  team: TeamMember[];
  now?: number;
  /** When the remote was last fetched by DevHub (null: unknown). */
  fetchedAt?: number | null;
  /** Change reports waiting: author + title (read from .devhub/reports by default). */
  reports?: Array<{ author: string; title: string; status: string }>;
  handoffs?: Handoff[];
}

function readReports(root: string): Array<{ author: string; title: string; status: string }> {
  const out: Array<{ author: string; title: string; status: string }> = [];
  const dir = path.join(root, ".devhub", "reports");
  let ids: string[] = [];
  try {
    ids = fs.readdirSync(dir);
  } catch {
    return out;
  }
  for (const id of ids) {
    try {
      const r = JSON.parse(fs.readFileSync(path.join(dir, id, "report.json"), "utf8")) as { author?: string; title?: string; status?: string };
      if (r.author && r.title) out.push({ author: r.author, title: r.title, status: r.status ?? "" });
    } catch {
      /* not a report */
    }
  }
  return out;
}

export function teamPulse(input: PulseInput): TeamPulse {
  const { root, team } = input;
  const now = input.now ?? Date.now();
  const since = now - PULSE_DAYS * DAY;
  const keyOf = (who: string): string => {
    const m = team.find((t) => t.name.toLowerCase() === who.toLowerCase() || t.aliases.some((a) => a.toLowerCase() === who.toLowerCase()));
    return m ? `m:${m.id}` : `a:${who.toLowerCase()}`;
  };
  const people = new Map<string, PulseMember>();
  const person = (who: string): PulseMember => {
    const k = keyOf(who);
    let p = people.get(k);
    if (!p) {
      const m = team.find((t) => `m:${t.id}` === k);
      p = { id: m?.id ?? null, name: m?.name ?? who, commits: 0, lastAt: null, lastSubject: null, areas: [], branches: [], waiting: [], handed: [] };
      people.set(k, p);
    }
    return p;
  };
  for (const m of team) person(m.name);

  const base = baseRef(root);
  // Recent commits on every branch, once each (a commit on two branches is still one piece of work).
  const recent = git(root, ["-c", "core.quotepath=false", "log", "--all", "--no-merges", `--since=${Math.floor(since / 1000)}`, "-n", "800", LOG_FMT, "--name-only", "--relative", "--", "."]);
  const filesBy = new Map<string, string[]>();
  for (const c of recent.ok ? parseLog(recent.out) : []) {
    if (c.at < since) continue;
    const p = person(c.author);
    p.commits++;
    if (!p.lastAt || c.at > p.lastAt) {
      p.lastAt = c.at;
      p.lastSubject = c.subject.slice(0, 120);
    }
    const k = keyOf(c.author);
    filesBy.set(k, [...(filesBy.get(k) ?? []), ...c.files]);
  }
  for (const [k, files] of filesBy) people.get(k)!.areas = topAreas(files);

  // Unmerged branches: a remote-tracking copy of a local branch counts once (the local name wins).
  const branchFiles: Array<{ key: string; branch: string; ref: string; files: string[] }> = [];
  if (base) {
    const refs = git(root, ["for-each-ref", "--sort=-committerdate", "--format=%(refname)%09%(refname:short)%09%(committerdate:unix)", "refs/heads", "refs/remotes"]);
    const seen = new Set<string>();
    const baseShort = base.replace(/^origin\//, "");
    let n = 0;
    for (const line of refs.ok ? refs.out.split("\n") : []) {
      const [full, short, ct] = line.split("\t");
      if (!full || !short || full.endsWith("/HEAD")) continue;
      const remote = full.startsWith("refs/remotes/");
      const name = remote ? short.replace(/^[^/]+\//, "") : short;
      if (name === baseShort || short === base || seen.has(name)) continue;
      seen.add(name);
      if (Number(ct) * 1000 < now - BRANCH_DAYS * DAY) continue;
      if (++n > MAX_BRANCHES) break;
      const log = git(root, ["-c", "core.quotepath=false", "log", "--no-merges", "-n", "60", LOG_FMT, "--name-only", "--relative", `${base}..${short}`, "--", "."]);
      const commits = log.ok ? parseLog(log.out) : [];
      if (!commits.length) continue; // merged, or nothing in this folder
      // The branch belongs to whoever wrote most of it.
      const tally = new Map<string, number>();
      for (const c of commits) tally.set(c.author, (tally.get(c.author) ?? 0) + 1);
      const owner = [...tally.entries()].sort((a, b) => b[1] - a[1])[0][0];
      const files = [...new Set(commits.flatMap((c) => c.files))];
      const b: PulseBranch = { name, remote, ahead: commits.length, lastAt: Math.max(...commits.map((c) => c.at)), lastSubject: commits[0].subject.slice(0, 120), areas: topAreas(files), files: files.length };
      person(owner).branches.push(b);
      branchFiles.push({ key: keyOf(owner), branch: name, ref: full, files });
    }
  }

  // Waiting for agreement, and work handed to the person.
  const reports = input.reports ?? readReports(root);
  for (const r of reports) if (r.status === "open") person(r.author).waiting.push(r.title.slice(0, 120));
  let handoffs: Handoff[] = [];
  try {
    handoffs = input.handoffs ?? resolveOpen(listHandoffs(root));
  } catch {
    /* no handoff records */
  }
  for (const h of handoffs) for (const to of h.to ?? []) person(to).handed.push(`${h.title.slice(0, 100)} (${h.author})`);

  // Overlaps: the same file, or failing that the same folder, in two people's unmerged branches.
  const overlaps: PulseOverlap[] = [];
  const refs = new Map<PulseOverlap, [string, string]>();
  for (let i = 0; i < branchFiles.length; i++) {
    for (let j = i + 1; j < branchFiles.length; j++) {
      const a = branchFiles[i];
      const b = branchFiles[j];
      if (a.key === b.key) continue;
      const same = a.files.filter((f) => b.files.includes(f));
      const areas = same.length ? topAreas(same) : topAreas(a.files, 99).filter((x) => x !== "(맨 위)" && topAreas(b.files, 99).includes(x));
      if (!areas.length) continue;
      overlaps.push({
        level: same.length ? "file" : "folder",
        areas: areas.slice(0, MAX_AREAS),
        files: same.slice(0, 5),
        conflicts: null,
        who: [
          { name: people.get(a.key)!.name, branch: a.branch },
          { name: people.get(b.key)!.name, branch: b.branch },
        ],
      });
      refs.set(overlaps.at(-1)!, [a.ref, b.ref]);
    }
  }
  overlaps.sort((x, y) => (x.level === y.level ? y.files.length - x.files.length : x.level === "file" ? -1 : 1));
  for (const o of overlaps.slice(0, 20)) if (o.level === "file") o.conflicts = tryMerge(root, ...refs.get(o)!);
  overlaps.sort((x, y) => (y.conflicts?.length ?? 0) - (x.conflicts?.length ?? 0));

  const members = [...people.values()].sort((a, b) => Number(!a.id) - Number(!b.id) || (b.lastAt ?? 0) - (a.lastAt ?? 0) || a.name.localeCompare(b.name));
  return { root, at: now, base, days: PULSE_DAYS, fetchedAt: input.fetchedAt ?? fetchHeadAt(root), members, overlaps: overlaps.slice(0, 20) };
}

/** Merges two branches in git's object store only: no branch, index or file of anyone's changes. */
export function tryMerge(root: string, a: string, b: string): string[] | null {
  const r = git(root, ["-c", "core.quotepath=false", "merge-tree", "--write-tree", "--name-only", "--no-messages", a, b]);
  const [tree, ...files] = r.out.split("\n").map((l) => l.trim());
  // Git before 2.38 does not know --write-tree; unrelated histories also end here.
  if (!/^[0-9a-f]{40,64}$/.test(tree ?? "")) return null;
  return r.ok ? [] : [...new Set(files.filter(Boolean))].slice(0, 10);
}
const clash = (o: PulseOverlap): string => (o.conflicts?.length ? ` (지금 합치면 충돌: ${o.conflicts.join(", ")})` : o.conflicts ? " (지금 합쳐도 충돌은 없음)" : "");

/** When the repository last fetched (FETCH_HEAD's time), whoever ran it. */
export function fetchHeadAt(root: string): number | null {
  const dir = git(root, ["rev-parse", "--git-dir"]);
  if (!dir.ok) return null;
  try {
    return fs.statSync(path.resolve(root, dir.out.trim(), "FETCH_HEAD")).mtimeMs;
  } catch {
    return null;
  }
}

/** Bring remote branches up to date. Only reads from the remote; never pushes or merges. */
export function fetchRemote(root: string): { ok: boolean; error: string | null } {
  const remotes = git(root, ["remote"]);
  if (!remotes.ok) return { ok: false, error: remotes.err.slice(0, 300) || "git 저장소가 아닙니다" };
  if (!remotes.out.trim()) return { ok: false, error: "이 저장소에는 원격이 없습니다" };
  const r = git(root, ["fetch", "--all", "--prune", "--quiet"], { env: { GIT_TERMINAL_PROMPT: "0" } });
  return { ok: r.ok, error: r.ok ? null : r.err.slice(0, 300) || "git fetch 실패" };
}

const ago = (t: number, now: number): string => {
  const h = Math.round((now - t) / 3_600_000);
  return h < 1 ? "방금" : h < 24 ? `${h}시간 전` : `${Math.round(h / 24)}일 전`;
};

/** One line per person plus the overlaps, for the control chat and the briefing. */
export function pulseText(p: TeamPulse, now = p.at): string {
  const lines: string[] = [];
  for (const m of p.members) {
    const bits: string[] = [];
    if (m.commits) bits.push(`최근 ${p.days}일 커밋 ${m.commits}개${m.areas.length ? `(${m.areas.join(", ")})` : ""}, 마지막 ${ago(m.lastAt!, now)} "${m.lastSubject}"`);
    for (const b of m.branches.slice(0, 3)) bits.push(`진행 중 ${b.name}(커밋 ${b.ahead}개, ${b.areas.join(", ")})`);
    if (m.waiting.length) bits.push(`동의 기다리는 보고서 ${m.waiting.length}개`);
    if (m.handed.length) bits.push(`넘겨받을 일 ${m.handed.length}개`);
    if (!bits.length && !m.id) continue;
    lines.push(`- ${m.name}: ${bits.length ? bits.join(" · ") : `최근 ${p.days}일 기록 없음`}`);
  }
  for (const o of p.overlaps.slice(0, 5)) lines.push(`! 겹침: ${o.who.map((w) => `${w.name}(${w.branch})`).join("와 ")}가 ${o.level === "file" ? `같은 파일 ${o.files.join(", ")}` : `같은 폴더 ${o.areas.join(", ")}`}를 고치는 중${clash(o)}`);
  return lines.join("\n");
}

/** What a person should know about the others: overlaps with their branches, then who is doing what. */
export function pulseFor(p: TeamPulse, memberId: string): string[] {
  const me = p.members.find((m) => m.id === memberId);
  if (!me) return [];
  const out: string[] = [];
  for (const o of p.overlaps) {
    const mine = o.who.find((w) => w.name === me.name);
    const other = o.who.find((w) => w.name !== me.name);
    if (!mine || !other) continue;
    out.push(`- ${other.name}의 ${other.branch}가 내 ${mine.branch}와 ${o.level === "file" ? `같은 파일(${o.files.join(", ")})` : `같은 폴더(${o.areas.join(", ")})`}를 고칩니다${clash(o)}. 먼저 이야기해 두세요`);
  }
  for (const m of p.members) {
    if (m === me || !m.id || (!m.commits && !m.branches.length)) continue;
    const doing = m.branches[0] ? `${m.branches[0].name}(${m.branches[0].areas.join(", ")})` : m.areas.join(", ");
    out.push(`- ${m.name}: ${doing}${m.lastSubject ? ` · 최근 "${m.lastSubject}"` : ""}`);
  }
  return out;
}
