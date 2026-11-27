import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { WorktreeInfo } from "./protocol.js";
import { RunnerError } from "./errors.js";

/**
 * A session can work in a git worktree of its own: a separate checkout on a new branch, so two
 * sessions on the same project never write into each other's files. When it ends, the result is
 * applied to the original folder as a patch, or thrown away.
 *
 * The repository can be a large monorepo, so the worktree checks out only the session's folder
 * (sparse checkout). It starts from the folder as it is now: uncommitted changes to tracked files are
 * in it (through `git stash create`, which leaves the original untouched); new untracked files are not.
 */

function git(cwd: string, args: string[], input?: string): string {
  return execFileSync("git", args, { cwd, windowsHide: true, timeout: 120_000, maxBuffer: 64 * 1024 * 1024, encoding: "utf8", input, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
}

function gitError(e: unknown): string {
  const err = e as { stderr?: string; message?: string };
  return (err.stderr || err.message || String(e)).trim().split(/\r?\n/).slice(-3).join(" ").slice(0, 400);
}

/** Where worktrees go: next to the repository, never inside it (tools would see a repo in a repo). */
export function worktreeBase(repoRoot: string, override?: string | null): string {
  return override ? path.resolve(override) : path.join(path.dirname(repoRoot), ".devhub-worktrees", path.basename(repoRoot));
}

export function createWorktree(original: string, sessionId: string, baseOverride?: string | null): WorktreeInfo {
  let repoRoot: string;
  try {
    repoRoot = path.resolve(git(original, ["rev-parse", "--show-toplevel"]).trim());
  } catch {
    throw new RunnerError("bad_request", "작업 공간을 따로 쓰려면 git 저장소 안의 폴더여야 합니다");
  }
  try {
    git(repoRoot, ["rev-parse", "--verify", "HEAD"]);
  } catch {
    throw new RunnerError("bad_request", "커밋이 하나도 없는 저장소에서는 작업 공간을 만들 수 없습니다");
  }
  const rel = path.relative(repoRoot, path.resolve(original)).replace(/\\/g, "/");
  // A commit of the current state (index and working tree) without touching either; empty when clean.
  let base = git(repoRoot, ["rev-parse", "HEAD"]).trim();
  try {
    base = git(repoRoot, ["stash", "create", `devhub ${sessionId}`]).trim() || base;
  } catch {
    /* start from the last commit */
  }
  const wt = path.join(worktreeBase(repoRoot, baseOverride), sessionId);
  const branch = `devhub/${sessionId}`;
  fs.mkdirSync(path.dirname(wt), { recursive: true });
  try {
    git(repoRoot, ["worktree", "add", "--no-checkout", "-b", branch, wt, base]);
    if (rel) git(wt, ["sparse-checkout", "set", "--cone", rel]);
    git(wt, ["checkout"]);
  } catch (e) {
    // Leave nothing half made behind.
    try {
      git(repoRoot, ["worktree", "remove", "--force", wt]);
    } catch {
      /* not created */
    }
    try {
      git(repoRoot, ["branch", "-D", branch]);
    } catch {
      /* not created */
    }
    throw new RunnerError("internal", `작업 공간을 만들지 못했습니다: ${gitError(e)}`);
  }
  const cwd = rel ? path.join(wt, ...rel.split("/")) : wt;
  fs.mkdirSync(cwd, { recursive: true });
  return { repoRoot, path: wt, cwd, original: path.resolve(original), branch, base, state: "kept", error: null };
}

/** Everything the session changed in its worktree, as a binary patch against where it started. */
export function worktreePatch(info: WorktreeInfo): string {
  git(info.path, ["add", "-A"]);
  return git(info.path, ["diff", "--cached", "--binary", info.base ?? "HEAD"]);
}

/** Changed files of the worktree, relative to the repository. */
export function worktreeFiles(info: WorktreeInfo): string[] {
  try {
    git(info.path, ["add", "-A"]);
    return git(info.path, ["diff", "--cached", "--name-only", info.base ?? "HEAD"]).split(/\r?\n/).filter(Boolean).slice(0, 200);
  } catch {
    return [];
  }
}

export function discardWorktree(info: WorktreeInfo): WorktreeInfo {
  try {
    git(info.repoRoot, ["worktree", "remove", "--force", info.path]);
  } catch (e) {
    // Already gone (removed by hand): still drop the branch below.
    if (fs.existsSync(info.path)) return { ...info, error: `버리지 못했습니다: ${gitError(e)}` };
    try {
      git(info.repoRoot, ["worktree", "prune"]);
    } catch {
      /* nothing to prune */
    }
  }
  try {
    git(info.repoRoot, ["branch", "-D", info.branch]);
  } catch {
    /* already deleted */
  }
  return { ...info, state: "discarded", error: null };
}

/**
 * Apply the worktree's changes to the original checkout, then remove the worktree. A patch that does
 * not apply cleanly (the same lines changed there meanwhile) changes nothing and keeps the worktree.
 */
export function applyWorktree(info: WorktreeInfo): WorktreeInfo {
  if (info.state !== "kept") throw new RunnerError("bad_request", "이미 적용했거나 버린 작업 공간입니다");
  if (!fs.existsSync(info.path)) return { ...info, error: "작업 공간 폴더가 없습니다. 버리기로 정리하세요." };
  let patch: string;
  try {
    patch = worktreePatch(info);
  } catch (e) {
    return { ...info, error: `변경을 읽지 못했습니다: ${gitError(e)}` };
  }
  if (patch.trim()) {
    try {
      git(info.repoRoot, ["apply", "--check", "--binary", "-"], patch);
      git(info.repoRoot, ["apply", "--binary", "-"], patch);
    } catch (e) {
      return { ...info, error: `원래 폴더에 그대로 적용되지 않습니다(같은 줄이 그사이 바뀜). 작업 공간은 남겨 둡니다: ${gitError(e)}` };
    }
  }
  return { ...discardWorktree(info), state: "applied" };
}
