import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { RunnerError } from "./errors.js";

/**
 * Git as a scratch store for commits.
 *
 * A snapshot pins the exact content of some changed files as a real commit object on a hidden ref
 * (`refs/devhub/snapshots/<id>`). It never touches the branch, the index or the working tree, so a
 * person or an AI can take as many as they like while they work. A change report points at one
 * snapshot: everyone reads and agrees to that exact content, and the final commit is made only when
 * the files on disk still match it ("커밋한 것 = 검토한 것").
 *
 * Refs under refs/devhub are shared by every worktree of the repository and can be pushed
 * (`git push origin 'refs/devhub/*:refs/devhub/*'`) to share snapshots with the team.
 */

export const SNAPSHOT_REF = "refs/devhub/snapshots";
const MAX_BUFFER = 32 * 1024 * 1024;

export interface GitResult {
  ok: boolean;
  out: string;
  err: string;
}

export function git(cwd: string, args: string[], opts: { env?: NodeJS.ProcessEnv; input?: string } = {}): GitResult {
  const r = spawnSync("git", args, { cwd, env: { ...process.env, ...opts.env }, input: opts.input, windowsHide: true, encoding: "utf8", maxBuffer: MAX_BUFFER, timeout: 30_000 });
  return { ok: r.status === 0, out: r.stdout ?? "", err: (r.stderr ?? "").trim() || (r.error ? r.error.message : "") };
}

function must(cwd: string, args: string[], opts: { env?: NodeJS.ProcessEnv; input?: string } = {}): string {
  const r = git(cwd, args, opts);
  if (!r.ok) throw new RunnerError("bad_request", `git ${args[0]} 실패: ${r.err.slice(0, 300)}`);
  return r.out;
}

/** The repository top folder of `cwd` (forward slashes), or null outside git. */
export function repoRoot(cwd: string): string | null {
  const r = git(cwd, ["rev-parse", "--show-toplevel"]);
  return r.ok ? path.resolve(r.out.trim()) : null;
}

export function requireRepo(cwd: string): string {
  const root = repoRoot(cwd);
  if (!root) throw new RunnerError("bad_request", "git 저장소가 아닌 폴더입니다");
  if (!git(root, ["rev-parse", "--verify", "-q", "HEAD"]).ok) throw new RunnerError("bad_request", "아직 커밋이 하나도 없는 저장소입니다. 첫 커밋을 먼저 만드세요");
  return root;
}

export function headCommit(root: string): string {
  return must(root, ["rev-parse", "HEAD"]).trim();
}

export interface ChangedFile {
  path: string;
  /** Two-letter porcelain code reduced to one word. */
  status: "added" | "modified" | "deleted" | "renamed" | "untracked";
}

/** Every changed file of the repository, paths from its top folder (porcelain v1). */
export function changedFiles(root: string): ChangedFile[] {
  const raw = must(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  const parts = raw.split("\0").filter(Boolean);
  const out: ChangedFile[] = [];
  for (let i = 0; i < parts.length; i++) {
    const code = parts[i].slice(0, 2);
    const p = parts[i].slice(3).replace(/\\/g, "/");
    if (code[0] === "R" || code[0] === "C") i += 1;
    const status: ChangedFile["status"] = code === "??" ? "untracked" : code.includes("D") ? "deleted" : code.includes("A") ? "added" : code[0] === "R" ? "renamed" : "modified";
    if (p.startsWith(".devhub/reports/") || p.startsWith(".devhub/snapshots/")) continue;
    out.push({ path: p, status });
  }
  return out;
}

/** Fallback identity so commit-tree works on a machine without user.name / user.email. */
function identityEnv(root: string, who: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  if (!git(root, ["config", "user.name"]).out.trim()) {
    env.GIT_AUTHOR_NAME = who || "DevHub";
    env.GIT_COMMITTER_NAME = who || "DevHub";
  }
  if (!git(root, ["config", "user.email"]).out.trim()) {
    env.GIT_AUTHOR_EMAIL = "devhub@localhost";
    env.GIT_COMMITTER_EMAIL = "devhub@localhost";
  }
  return env;
}

export interface Snapshot {
  id: string;
  ref: string;
  commit: string;
  /** HEAD when it was taken. */
  base: string;
  message: string;
  author: string;
  at: number;
  paths: string[];
}

/**
 * Choose what goes into a snapshot: the requested paths that are really changed, or every change.
 * A requested path may be given relative to a sub folder (`cwd`); it is matched from the top too.
 */
export function pickPaths(root: string, requested: string[] | null | undefined, cwd?: string): string[] {
  const changed = changedFiles(root);
  if (!requested?.length) return changed.map((c) => c.path);
  const known = new Set(changed.map((c) => c.path));
  const sub = cwd ? path.relative(root, path.resolve(cwd)).replace(/\\/g, "/") : "";
  const out = new Set<string>();
  for (const r of requested) {
    const p = r.replace(/\\/g, "/").replace(/^\.\//, "");
    const candidates = [p, sub && !sub.startsWith("..") ? `${sub}/${p}` : ""].filter(Boolean);
    for (const c of candidates) if (known.has(c)) out.add(c);
    // A folder picks every change under it.
    for (const k of known) if (candidates.some((c) => k.startsWith(`${c.replace(/\/$/, "")}/`))) out.add(k);
  }
  return [...out];
}

/** Take a snapshot of `paths` (all changes when empty) on a hidden ref. Branch, index and files stay as they are. */
export function takeSnapshot(root: string, opts: { paths?: string[] | null; message: string; author: string; cwd?: string }): Snapshot {
  const paths = pickPaths(root, opts.paths, opts.cwd);
  if (!paths.length) throw new RunnerError("bad_request", "바뀐 파일이 없습니다");
  const base = headCommit(root);
  const index = path.join(os.tmpdir(), `devhub-snap-${randomUUID()}.index`);
  const env = { GIT_INDEX_FILE: index };
  try {
    must(root, ["read-tree", base], { env });
    // In chunks: Windows has a short command line.
    for (let i = 0; i < paths.length; i += 100) must(root, ["add", "-A", "--", ...paths.slice(i, i + 100)], { env });
    const tree = must(root, ["write-tree"], { env }).trim();
    const id = `s-${Date.now().toString(36)}-${randomUUID().slice(0, 4)}`;
    const message = `${oneLine(opts.message) || "DevHub 스냅샷"}\n\nDevHub-Snapshot: ${id}\nDevHub-Author: ${oneLine(opts.author)}\nDevHub-Paths: ${paths.length}\n`;
    const commit = must(root, ["commit-tree", tree, "-p", base, "-F", "-"], { env: identityEnv(root, opts.author), input: message }).trim();
    const ref = `${SNAPSHOT_REF}/${id}`;
    must(root, ["update-ref", ref, commit]);
    return { id, ref, commit, base, message: oneLine(opts.message) || "DevHub 스냅샷", author: oneLine(opts.author), at: Date.now(), paths };
  } finally {
    fs.rmSync(index, { force: true });
  }
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 200);

/** Files a snapshot changed against its base (works for any commit pair). */
export function snapshotPaths(root: string, commit: string): string[] {
  return must(root, ["diff", "--name-only", "-z", "--no-renames", `${commit}^`, commit])
    .split("\0")
    .filter(Boolean)
    .map((p) => p.replace(/\\/g, "/"));
}

export function listSnapshots(root: string): Snapshot[] {
  const r = git(root, ["for-each-ref", "--sort=-creatordate", `--format=%(refname)%00%(objectname)%00%(creatordate:unix)%00%(contents)%00%01`, SNAPSHOT_REF]);
  if (!r.ok) return [];
  const out: Snapshot[] = [];
  for (const rec of r.out.split("\x01").map((s) => s.replace(/^\n/, "")).filter((s) => s.trim())) {
    const [ref, commit, at, body] = rec.split("\0");
    if (!ref || !commit) continue;
    const id = ref.slice(SNAPSHOT_REF.length + 1);
    const author = /DevHub-Author: (.*)/.exec(body ?? "")?.[1]?.trim() ?? "";
    const base = git(root, ["rev-parse", `${commit}^`]).out.trim();
    out.push({ id, ref, commit, base, message: (body ?? "").split("\n")[0], author, at: Number(at) * 1000, paths: [] });
  }
  return out;
}

export function getSnapshot(root: string, id: string): Snapshot {
  if (!/^[A-Za-z0-9_-]{1,60}$/.test(id)) throw new RunnerError("bad_request", "스냅샷 id가 올바르지 않습니다");
  const s = listSnapshots(root).find((x) => x.id === id);
  if (!s) throw new RunnerError("not_found", `스냅샷 ${id} 없음`);
  return { ...s, paths: snapshotPaths(root, s.commit) };
}

export function dropSnapshot(root: string, id: string): void {
  const s = getSnapshot(root, id);
  must(root, ["update-ref", "-d", s.ref]);
}

/** Blob id of each path in a tree-ish (missing = absent there). */
export function blobsAt(root: string, treeish: string, paths: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (let i = 0; i < paths.length; i += 100) {
    const r = git(root, ["ls-tree", "-r", "-z", treeish, "--", ...paths.slice(i, i + 100)]);
    for (const line of r.out.split("\0").filter(Boolean)) {
      const tab = line.indexOf("\t");
      const blob = line.slice(0, tab).split(" ")[2];
      out.set(line.slice(tab + 1).replace(/\\/g, "/"), blob);
    }
  }
  return out;
}

/** Blob id the working tree file would get if added now (missing file = absent). */
function blobsOnDisk(root: string, paths: string[]): Map<string, string> {
  const out = new Map<string, string>();
  const present = paths.filter((p) => fs.existsSync(path.join(root, p)));
  for (let i = 0; i < present.length; i += 100) {
    const chunk = present.slice(i, i + 100);
    const ids = must(root, ["hash-object", "--", ...chunk]).trim().split(/\r?\n/);
    chunk.forEach((p, k) => out.set(p, ids[k]));
  }
  return out;
}

export interface Freshness {
  /** The files on disk are exactly what the snapshot holds. */
  fresh: boolean;
  /** Files changed on disk since the snapshot. */
  changed: string[];
  /** Files someone committed on top of the snapshot's base since then. */
  baseMoved: string[];
}

export function checkFreshness(root: string, snap: { commit: string; base: string }, paths: string[]): Freshness {
  const want = blobsAt(root, snap.commit, paths);
  const disk = blobsOnDisk(root, paths);
  const changed = paths.filter((p) => want.get(p) !== disk.get(p));
  const head = headCommit(root);
  let baseMoved: string[] = [];
  if (head !== snap.base) {
    const before = blobsAt(root, snap.base, paths);
    const now = blobsAt(root, head, paths);
    baseMoved = paths.filter((p) => before.get(p) !== now.get(p));
  }
  return { fresh: changed.length === 0 && baseMoved.length === 0, changed, baseMoved };
}

/**
 * Commit exactly what a snapshot holds for `paths` onto the current branch. Refuses unless the files on
 * disk still match it and nobody committed those files since. Other staged changes stay staged.
 * `extraPaths` (the report folder) are committed as they are on disk.
 */
export function commitSnapshot(root: string, snap: { commit: string; base: string }, paths: string[], message: string, extraPaths: string[] = []): string {
  const f = checkFreshness(root, snap, paths);
  if (!f.fresh) {
    const what = [f.changed.length ? `검토 뒤 바뀐 파일 ${f.changed.slice(0, 5).join(", ")}` : "", f.baseMoved.length ? `그사이 다른 커밋이 고친 파일 ${f.baseMoved.slice(0, 5).join(", ")}` : ""].filter(Boolean).join(" / ");
    throw new RunnerError("bad_request", `검토한 내용과 지금 파일이 다릅니다(${what}). 보고서를 다시 만들어 검토받으세요`);
  }
  const all = [...paths, ...extraPaths.filter((p) => fs.existsSync(path.join(root, p)))];
  for (let i = 0; i < all.length; i += 100) must(root, ["add", "-A", "--", ...all.slice(i, i + 100)]);
  const msgFile = path.join(os.tmpdir(), `devhub-commit-${randomUUID()}.txt`);
  fs.writeFileSync(msgFile, message, "utf8");
  try {
    const r = git(root, ["commit", "-F", msgFile, "--only", "--", ...all]);
    if (!r.ok) throw new RunnerError("bad_request", `커밋하지 못했습니다: ${(r.err || r.out).slice(0, 400)}`);
  } finally {
    fs.rmSync(msgFile, { force: true });
  }
  return headCommit(root);
}

/**
 * Put the snapshot's content of `paths` back on disk. The current content is snapshotted first, so the
 * restore itself can be undone; returns that backup.
 */
export function restoreSnapshot(root: string, id: string, paths: string[] | null, author: string): { restored: string[]; backup: Snapshot | null } {
  const s = getSnapshot(root, id);
  const targets = paths?.length ? s.paths.filter((p) => paths.includes(p)) : s.paths;
  if (!targets.length) throw new RunnerError("bad_request", "되돌릴 파일이 없습니다");
  let backup: Snapshot | null = null;
  const changedNow = new Set(changedFiles(root).map((c) => c.path));
  const dirty = targets.filter((p) => changedNow.has(p));
  if (dirty.length) backup = takeSnapshot(root, { paths: dirty, message: `되돌리기 전 (${id})`, author });
  const blobs = blobsAt(root, s.commit, targets);
  for (const p of targets) {
    const file = path.join(root, p);
    const blob = blobs.get(p);
    if (!blob) {
      fs.rmSync(file, { force: true });
      continue;
    }
    const r = spawnSync("git", ["cat-file", "blob", blob], { cwd: root, windowsHide: true, maxBuffer: MAX_BUFFER });
    if (r.status !== 0) throw new RunnerError("bad_request", `${p}를 읽지 못했습니다`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, r.stdout);
  }
  return { restored: targets, backup };
}

/** Unified diff of a snapshot against its base, limited to `paths`. */
export function snapshotDiff(root: string, snap: { commit: string; base: string }, paths?: string[]): string {
  return must(root, ["diff", "--no-color", "--no-ext-diff", "--no-renames", "-U3", snap.base, snap.commit, "--", ...(paths ?? [])]);
}
