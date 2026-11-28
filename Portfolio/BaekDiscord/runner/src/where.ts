import fs from "node:fs";
import path from "node:path";
import type { CodePlace } from "./protocol.js";
import { SKIP, markersOf } from "./fsbrowse.js";
import { writeJsonAtomic } from "./store/files.js";
import { redactSecrets } from "./security.js";

/**
 * Where the code really is, when it is not the folder a session works in: an isolated worktree (the
 * changes go back to the original folder), a session started above the code (a workspace folder, a
 * monorepo root), or changes that all landed in one subfolder. People see it next to the folder, can
 * confirm it or leave a memo, and later sessions in that folder are told where to look.
 */

/** Markers of actual code (not just a git folder or a CLAUDE.md). */
const CODE_MARKERS = new Set(["node", "python", "flutter", "unity", "rust", "go", "java"]);
const MAX_CANDIDATES = 6;

const norm = (p: string) => path.resolve(p).replace(/[\\/]+$/, "");
const same = (a: string, b: string) => (process.platform === "win32" ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b));
const under = (dir: string, p: string) => {
  const rel = path.relative(norm(dir), norm(p));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
};

export function hasCode(dir: string): boolean {
  return markersOf(dir).some((m) => CODE_MARKERS.has(m));
}

/** Folders with code right below `dir` (and one level further), nearest first. */
export function codeBelow(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string, depth: number) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith(".") || SKIP.has(e.name)) continue;
      const full = path.join(d, e.name);
      if (hasCode(full)) out.push(full);
      else if (depth < 1) walk(full, depth + 1);
      if (out.length >= MAX_CANDIDATES) return;
    }
  };
  walk(dir, 0);
  return out;
}

/** The deepest folder holding every changed file (paths relative to the repository root). */
export function commonFolder(repoRoot: string, files: string[]): string | null {
  const dirs = files.filter(Boolean).map((f) => path.dirname(path.join(repoRoot, f)));
  if (!dirs.length) return null;
  let common = norm(dirs[0]);
  for (const d of dirs.slice(1)) {
    while (!same(common, d) && !under(common, d)) {
      const up = path.dirname(common);
      if (up === common) return null;
      common = up;
    }
  }
  // A changed file deep in src/ means the project is the nearest folder with code above it.
  for (let d = common; under(repoRoot, d) || same(repoRoot, d); d = path.dirname(d)) {
    if (hasCode(d)) return d;
    if (same(d, repoRoot)) break;
  }
  return common;
}

export interface WhereMemo {
  /** The folder a person confirmed as the code, or null when only a memo was left. */
  code: string | null;
  memo: string;
  by: string;
  at: number;
}

interface Stored {
  memos: Record<string, WhereMemo>;
  /** Where the changes of sessions started in a folder actually landed, and how often. */
  learned: Record<string, Record<string, number>>;
}

export class WhereBook {
  private data: Stored = { memos: {}, learned: {} };

  constructor(private file: string | null) {
    if (!file) return;
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<Stored>;
      this.data = { memos: raw.memos ?? {}, learned: raw.learned ?? {} };
    } catch {
      /* nothing saved yet */
    }
  }

  private save(): void {
    if (!this.file) return;
    try {
      writeJsonAtomic(this.file, this.data);
    } catch {
      /* still works in memory */
    }
  }

  private key(dir: string): string {
    const k = norm(dir);
    return process.platform === "win32" ? k.toLowerCase() : k;
  }

  memo(dir: string): WhereMemo | null {
    return this.data.memos[this.key(dir)] ?? null;
  }

  setMemo(dir: string, m: { code: string | null; memo: string }, by: string, now = Date.now()): WhereMemo | null {
    const k = this.key(dir);
    const memo = redactSecrets(m.memo.trim()).slice(0, 500);
    if (!m.code && !memo) {
      delete this.data.memos[k];
      this.save();
      return null;
    }
    const v: WhereMemo = { code: m.code ? norm(m.code) : null, memo, by: by.slice(0, 60), at: now };
    this.data.memos[k] = v;
    this.save();
    return v;
  }

  /** A session started in `work` changed files in `code`. */
  learn(work: string, code: string): void {
    if (same(work, code)) return;
    const k = this.key(work);
    const counts = (this.data.learned[k] ??= {});
    counts[norm(code)] = (counts[norm(code)] ?? 0) + 1;
    this.save();
  }

  learnedOf(dir: string): Array<{ code: string; count: number }> {
    return Object.entries(this.data.learned[this.key(dir)] ?? {})
      .map(([code, count]) => ({ code, count }))
      .sort((a, b) => b.count - a.count);
  }
}

export interface PlaceInput {
  /** The folder the session runs in (a worktree folder for an isolated session). */
  work: string;
  /** Isolated session: the folder it was asked to work in. */
  original?: string | null;
  repoRoot?: string | null;
  /** Changed files of a finished session, relative to `repoRoot`. */
  files?: string[] | null;
}

/** Where the code is for a folder (or a session in it), with the reason, a person's memo, and what was learned. */
export function placeOf(i: PlaceInput, book: WhereBook | null): CodePlace {
  const work = norm(i.work);
  const asked = i.original ? norm(i.original) : work;
  const memo = book?.memo(asked) ?? null;
  const learned = book?.learnedOf(asked) ?? [];
  const repo = i.repoRoot ? norm(i.repoRoot) : null;
  const base: CodePlace = { work, code: asked, repo: repo && !same(repo, asked) ? repo : null, differs: false, why: "", memo: memo?.memo || null, memoBy: memo?.by ?? null, confirmed: false, candidates: [] };

  if (i.original && !same(i.original, work)) {
    return { ...base, code: asked, differs: true, why: "격리된 작업 공간에서 돕니다. 끝나면 바뀐 것을 원래 폴더에 적용하거나 브랜치로 남깁니다" };
  }
  if (memo?.code) {
    return { ...base, code: memo.code, differs: !same(memo.code, work), why: `${memo.by}가 확인한 코드 위치`, confirmed: true };
  }
  const changed = repo && i.files?.length ? commonFolder(repo, i.files) : null;
  if (changed && under(work, changed)) {
    return { ...base, code: changed, differs: true, why: "바뀐 파일이 모두 이 폴더 안에 있습니다" };
  }
  if (hasCode(work)) return { ...base, why: base.repo ? "git 저장소는 위 폴더입니다(모노레포)" : "" };
  const top = learned[0];
  if (top && fs.existsSync(top.code)) {
    return { ...base, code: top.code, differs: true, why: `이 폴더에서 시작한 세션 ${top.count}번이 여기를 고쳤습니다`, candidates: learned.slice(1, MAX_CANDIDATES).map((l) => l.code) };
  }
  const below = codeBelow(work);
  if (below.length === 1) return { ...base, code: below[0], differs: true, why: "이 폴더에는 코드가 없고, 아래 한 곳에만 있습니다" };
  if (below.length > 1) return { ...base, differs: true, code: work, why: `이 폴더에는 코드가 없고, 아래 ${below.length}곳에 나뉘어 있습니다. 어디를 고칠지 지시에 적거나 폴더를 고르세요`, candidates: below };
  return base;
}

/** The lines put in front of a session's instruction when its folder is not where the code is. */
export function placeBlock(p: CodePlace): string {
  if (!p.differs && !p.memo) return "";
  const lines = ["## 코드 위치"];
  if (p.differs && !same(p.code, p.work)) lines.push(`이 세션은 ${p.work}에서 시작했지만, 실제 코드는 ${p.code}에 있습니다(${p.why}).`);
  else if (p.differs && p.candidates.length) lines.push(`이 폴더(${p.work})에는 코드가 없습니다. 코드가 있는 곳: ${p.candidates.join(", ")}`);
  if (p.memo) lines.push(`사람이 남긴 메모: ${p.memo}`);
  return lines.length > 1 ? `${lines.join("\n")}\n` : "";
}
