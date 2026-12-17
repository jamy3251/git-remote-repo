import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { RunnerError } from "./errors.js";
import { gather, terms } from "./knowledge.js";
import { OWNER, type Library, type LibraryItem, type Viewer, type Visibility } from "./library.js";
import { redactSecrets } from "./security.js";
import { git } from "./snapshot.js";
import { writeJsonAtomic } from "./store/files.js";
import type { Author, ReadJson } from "./trouble.js";

/**
 * 서가 (docs/designs/devhub-same-picture.md): everything the project has written, on one fixed set of
 * shelves, so people and AIs look in the same place. Rules put each item on a shelf and say why; a person
 * may move it, and that move is kept:
 *
 *   .devhub/shelves.json          moves of things the whole team already sees (files, team library items)
 *   <data>/shelves-private.json   moves of private and people-only library items: never in the repository
 */

export type ShelfId = "plan" | "decision" | "design" | "research" | "trouble" | "people" | "reference";
export interface ShelfDef {
  id: ShelfId;
  name: string;
  about: string;
  /** What to do when nothing is on it. */
  empty: string;
}
export const SHELVES: ShelfDef[] = [
  { id: "plan", name: "기획·기준", about: "무엇을 왜 만드나: 대주제, 확정 기획, 방향, 계획, 할 일", empty: "기획 기준이 없습니다. 대주제와 확정 사항부터 적으면 모든 AI가 같은 그림을 봅니다." },
  { id: "decision", name: "결정·회의", about: "무엇을 언제 왜 정했나: 결정, 안건, 회의록, 팀 기억", empty: "남은 결정이 없습니다. 회의나 토론이 끝나면 회의록을 남기세요." },
  { id: "design", name: "설계·기술", about: "어떻게 만드나: 설계서, 구조, 기술 안내, 스킬", empty: "설계 문서가 없습니다. 폴더 구조와 주요 흐름을 한 장으로 적어 보세요." },
  { id: "research", name: "조사·근거", about: "무엇을 근거로 정했나: 조사, 실험, 자료 정리", empty: "근거 자료가 없습니다. 목적 맞춤 조사나 보조 업무의 결과를 여기에 두세요." },
  { id: "trouble", name: "문제 해결", about: "막혔던 것과 푼 방법: 트러블슈팅 노트, 오류 안내", empty: "트러블슈팅 노트가 없습니다. 30분 넘게 막힌 문제는 노트로 남기세요." },
  { id: "people", name: "사람·합류", about: "누가 무엇을 맡고, 새 사람은 어디서 시작하나: 소개, 설명서, 인계", empty: "새 사람이 읽을 글이 없습니다. README나 안내 페이지부터 만드세요." },
  { id: "reference", name: "참고 자료", about: "바깥에서 가져온 글과 나머지", empty: "참고 자료가 없습니다. 자료실에 hwp·pdf·노션 글을 넣으면 여기에 놓입니다." },
];
const SHELF_IDS = new Set<string>(SHELVES.map((s) => s.id));
export const shelfName = (id: ShelfId) => SHELVES.find((s) => s.id === id)!.name;

export interface ShelfItem {
  /** "file:<path in the project>" or "lib:<library id>". */
  key: string;
  title: string;
  /** Path in the project; null for a library item. */
  ref: string | null;
  libraryId: string | null;
  visibility: Visibility;
  shelf: ShelfId;
  reason: string;
  moved: { by: string; at: number } | null;
  at: number;
  ageDays: number;
  stale: boolean;
  /** Fixed plan items (F1…) the text names. */
  fixed: string[];
  duplicates: Array<{ key: string; title: string; why: string }>;
}
export interface ShelfView {
  root: string;
  shelves: Array<ShelfDef & { items: ShelfItem[] }>;
  fixed: Array<{ id: string; text: string; items: number }>;
  hints: string[];
  total: number;
}

interface Doc {
  key: string;
  title: string;
  ref: string | null;
  lib: LibraryItem | null;
  text: string;
  at: number;
}

const MAX_FILE = 200_000;
const DAY = 86_400_000;
const posix = (p: string) => p.split(path.sep).join("/");

function readText(file: string): string | null {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > MAX_FILE) return null;
    return fs.readFileSync(file, "utf8").replace(/^﻿/, "").replace(/\r\n/g, "\n");
  } catch {
    return null;
  }
}

/** Last commit time per markdown file; a checkout resets file times, so git is asked first. */
function commitTimes(root: string): Map<string, number> {
  const out = new Map<string, number>();
  const log = git(root, ["-c", "core.quotepath=false", "log", "-n", "3000", "--relative", "--name-only", "--format=%x1e%ct", "--", "."]);
  if (!log.ok) return out;
  for (const rec of log.out.split("\x1e")) {
    const [ct, ...files] = rec.split("\n");
    const at = Number(ct) * 1000;
    if (!at) continue;
    for (const f of files) if (f && !out.has(f)) out.set(f, at);
  }
  // Edited since the last commit: the file's own time is the truth.
  const dirty = git(root, ["-c", "core.quotepath=false", "diff", "--name-only", "--relative", "HEAD", "--", "."]);
  if (dirty.ok) for (const f of dirty.out.split("\n")) if (f) out.delete(f);
  return out;
}

/** .devhub files that gather() does not read (or reads only in part). */
function devhubFiles(root: string): string[] {
  const out: string[] = [];
  const base = path.join(root, ".devhub");
  const names = (d: string) => {
    try {
      return fs.readdirSync(path.join(base, d)).sort();
    } catch {
      return [];
    }
  };
  for (const f of ["charter.md", "brief.md", "plan.md"]) if (fs.existsSync(path.join(base, f))) out.push(`.devhub/${f}`);
  for (const f of names("decisions")) if (f.endsWith(".md")) out.push(`.devhub/decisions/${f}`);
  for (const id of names("agenda")) for (const f of ["agenda.json", "agenda.md"]) if (fs.existsSync(path.join(base, "agenda", id, f))) out.push(`.devhub/agenda/${id}/${f}`);
  for (const id of names("trouble")) if (fs.existsSync(path.join(base, "trouble", id, "note.md"))) out.push(`.devhub/trouble/${id}/note.md`);
  return out.slice(0, 1000);
}

function titleOf(ref: string, raw: string): string {
  if (ref.endsWith(".json")) {
    try {
      const j = JSON.parse(raw) as { title?: unknown; question?: unknown };
      const t = j.title ?? j.question;
      if (typeof t === "string" && t.trim()) return t.trim().slice(0, 160);
    } catch {
      /* broken json: the path will do */
    }
    return ref;
  }
  const noCode = raw.replace(/^```[\s\S]*?^```/gm, "");
  return (/^title:\s*(.+)$/m.exec(/^---\n[\s\S]*?\n---/.exec(raw)?.[0] ?? "")?.[1] ?? /^#\s+(.+)$/m.exec(noCode)?.[1] ?? path.posix.basename(ref)).trim().slice(0, 160);
}

function collect(root: string, library: Pick<Library, "list" | "get"> | null, viewer: Viewer): Doc[] {
  const docs = new Map<string, Doc>();
  const times = commitTimes(root);
  const addFile = (ref: string, fallbackAt: number) => {
    if (docs.has(`file:${ref}`)) return;
    const raw = readText(path.join(root, ref));
    if (raw === null) return;
    let at = times.get(ref) ?? fallbackAt;
    if (!at) {
      try {
        at = fs.statSync(path.join(root, ref)).mtimeMs;
      } catch {
        at = 0;
      }
    }
    docs.set(`file:${ref}`, { key: `file:${ref}`, title: redactSecrets(titleOf(ref, raw)), ref, lib: null, text: redactSecrets(raw), at });
  };
  for (const f of devhubFiles(root)) addFile(f, 0);
  for (const c of gather(root)) {
    if (c.ref === "git" || c.ref === "worklog" || c.ref.startsWith("playbook/") || c.ref.startsWith(".devhub/library/")) continue;
    // Reports and skills are folders: one item each, with the text gather already put together.
    if (/^\.devhub\/(reports|skills)\//.test(c.ref)) {
      const key = `file:${c.ref}`;
      const had = docs.get(key);
      if (had) had.text += `\n${c.text}`;
      else docs.set(key, { key, title: c.title.slice(0, 160), ref: c.ref, lib: null, text: c.text, at: times.get(`${c.ref}/report.json`) ?? c.at });
      continue;
    }
    if (c.ref === ".devhub/memory.md") {
      const key = "file:.devhub/memory.md";
      const had = docs.get(key);
      if (had) had.text += `\n${c.text}`;
      else docs.set(key, { key, title: "팀 기억", ref: c.ref, lib: null, text: c.text, at: times.get(c.ref) ?? c.at });
      continue;
    }
    addFile(c.ref, c.at);
  }
  for (const item of library?.list(root, viewer) ?? []) {
    const text = library!.get(root, item.id, viewer)?.text ?? "";
    docs.set(`lib:${item.id}`, { key: `lib:${item.id}`, title: item.title, ref: null, lib: item, text, at: item.updatedAt });
  }
  return [...docs.values()];
}

const PATH_RULES: Array<[RegExp, ShelfId, string]> = [
  [/^\.devhub\/(charter|brief|plan)\.md$/, "plan", "팀이 정한 기준 파일"],
  [/^\.devhub\/(decisions|agenda|minutes)\//, "decision", "결정·안건·회의록 폴더"],
  [/^\.devhub\/memory\.md$/, "decision", "팀이 확정한 기억"],
  [/^\.devhub\/reports\//, "decision", "무엇을 왜 바꿨는지 동의한 기록"],
  [/^\.devhub\/trouble\//, "trouble", "트러블슈팅 노트 폴더"],
  [/^\.devhub\/research\//, "research", "조사 결과 폴더"],
  [/^\.devhub\/handoffs\//, "people", "다음 사람에게 넘긴 인계"],
  [/^\.devhub\/wiki\.md$/, "people", "새로 온 사람이 읽는 안내 페이지"],
  [/^\.devhub\/skills\//, "design", "일하는 방법을 적은 공유 스킬"],
  [/(^|\/)(adr|decisions?)(\/|-|\.)/i, "decision", "결정 기록 이름"],
  [/^(?!docs\/)(.*\/)?(claude|agents)\.md$/i, "design", "AI가 따르는 작업 안내"],
  [/(^|\/)(todos?|roadmap|backlog|prd|charter)\.md$/i, "plan", "할 일·계획 파일 이름"],
  [/(^|\/)(readme|contributing|onboarding|manual|getting-started)\.md$/i, "people", "처음 온 사람이 읽는 글"],
  [/(^|\/)(troubleshooting|playbook|errors?|faq|postmortems?)(\/|\.md$)/i, "trouble", "문제 해결 파일 이름"],
  [/(^|\/)(research|papers?|experiments?)(\/|\.md$)/i, "research", "조사·실험 이름"],
  [/(^|\/)(designs?|architecture|specs?)(\/|\.md$)/i, "design", "설계 폴더·파일 이름"],
  [/(^|\/)(business|planning|product)(\/|\.md$)/i, "plan", "기획·사업 폴더"],
];

const TITLE_RULES: Array<[RegExp, ShelfId]> = [
  [/회의록|회의|결정|안건|합의|minutes|meeting/i, "decision"],
  [/트러블|장애|오류|에러|문제 해결|해결 방법|troubleshoot|postmortem/i, "trouble"],
  [/기획|요구사항|로드맵|사업 계획|목표|기준|요구 사항|\bprd\b|roadmap/i, "plan"],
  [/설계|구조|아키텍처|\bapi\b|명세|스키마|기술 스택|design|architecture|\bspec\b/i, "design"],
  [/조사|연구|논문|실험|분석|벤치마크|설문|인터뷰|research|survey|benchmark|paper/i, "research"],
  [/온보딩|합류|설명서|팀 소개|역할|연락|onboarding|manual/i, "people"],
];

/** The shelf the rules pick, and why. Order: place in the project, title, tags. */
export function classify(d: { ref: string | null; title: string; tags?: string[] }): { shelf: ShelfId; reason: string } {
  if (d.ref) for (const [re, shelf, reason] of PATH_RULES) if (re.test(d.ref)) return { shelf, reason };
  for (const [re, shelf] of TITLE_RULES) {
    const m = re.exec(d.title);
    if (m) return { shelf, reason: `제목에 "${m[0]}"` };
  }
  for (const t of d.tags ?? []) for (const [re, shelf] of TITLE_RULES) if (re.test(t)) return { shelf, reason: `태그 "${t}"` };
  return { shelf: "reference", reason: d.ref ? "정해진 규칙에 맞는 이름이 없음" : "자료실에 넣은 글" };
}

/** Days after which an item deserves another look. Records of the past (decisions, reports, handoffs) never go stale. */
function staleAfter(shelf: ShelfId): number | null {
  if (shelf === "plan") return 60;
  if (shelf === "design" || shelf === "people") return 120;
  if (shelf === "research") return 365;
  return null;
}

/** Fixed items of the charter: "- [F1] text". */
export function fixedItems(root: string): Array<{ id: string; text: string }> {
  const raw = readText(path.join(root, ".devhub", "charter.md")) ?? "";
  const out = new Map<string, string>();
  for (const m of raw.matchAll(/^\s*[-*]\s*\[?\*{0,2}(F\d{1,3})\*{0,2}\]?[\s.:]+(.+)$/gm)) if (!out.has(m[1])) out.set(m[1], redactSecrets(m[2].trim()).slice(0, 200));
  return [...out].map(([id, text]) => ({ id, text }));
}

// ---- near duplicates: a small sketch of three-word runs -------------------------------------------

const SKETCH = 48;
const hash32 = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};
function sketch(text: string): number[] {
  const t = terms(text.slice(0, 60_000));
  if (t.length < 30) return [];
  const set = new Set<number>();
  for (let i = 0; i + 3 <= t.length; i++) set.add(hash32(`${t[i]} ${t[i + 1]} ${t[i + 2]}`));
  return [...set].sort((a, b) => a - b).slice(0, SKETCH);
}
function likeness(a: number[], b: number[]): number {
  if (!a.length || !b.length) return 0;
  const B = new Set(b);
  const union = [...new Set([...a, ...b])].sort((x, y) => x - y).slice(0, SKETCH);
  const A = new Set(a);
  return union.filter((x) => A.has(x) && B.has(x)).length / union.length;
}
const GENERIC = /^(readme|claude|agents|todos?|changelog|index|메모|제목 없음)(\.md)?$/i;
const normTitle = (t: string) => t.toLowerCase().replace(/[^a-z0-9가-힣]+/g, "");

function duplicates(docs: Doc[]): Map<string, ShelfItem["duplicates"]> {
  const out = new Map<string, ShelfItem["duplicates"]>();
  const fp = docs.map((d) => ({ d, flat: crypto.createHash("sha1").update(d.text.replace(/\s+/g, " ").trim()).digest("hex"), long: d.text.trim().length >= 40, sk: sketch(d.text), t: normTitle(d.title) }));
  const link = (a: Doc, b: Doc, why: string) => {
    for (const [x, y] of [[a, b], [b, a]]) out.set(x.key, [...(out.get(x.key) ?? []), { key: y.key, title: y.title, why }].slice(0, 5));
  };
  for (let i = 0; i < fp.length; i++)
    for (let j = i + 1; j < fp.length; j++) {
      const a = fp[i];
      const b = fp[j];
      if (a.long && a.flat === b.flat) link(a.d, b.d, "내용이 같음");
      else {
        const like = likeness(a.sk, b.sk);
        if (like >= 0.6) link(a.d, b.d, `내용이 ${Math.round(like * 100)}%쯤 같음`);
        else if (a.t.length >= 4 && a.t === b.t && !GENERIC.test(a.d.title)) link(a.d, b.d, "제목이 같음");
      }
    }
  return out;
}

// ---- moves ----------------------------------------------------------------------------------------

interface Move {
  shelf: ShelfId;
  by: string;
  at: number;
}
type Moves = Record<string, Move>;

const sharedFile = (root: string) => path.join(root, ".devhub", "shelves.json");
const cleanMoves = (v: unknown): Moves => {
  const out: Moves = {};
  if (v && typeof v === "object")
    for (const [k, m] of Object.entries(v as Record<string, Partial<Move>>)) if (/^(file|lib):/.test(k) && m && SHELF_IDS.has(String(m.shelf))) out[k] = { shelf: m.shelf as ShelfId, by: String(m.by ?? "").slice(0, 60), at: Number(m.at) || 0 };
  return out;
};
function readJsonFile(file: string): any {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    return {};
  }
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
const sorted = (m: Moves): Moves => Object.fromEntries(Object.entries(m).sort(([a], [b]) => a.localeCompare(b)));

export interface ShelfDeps {
  resolveRoot: (cwd: string) => string;
  library: Pick<Library, "list" | "get"> | null;
  dataDir: string;
  log?: (text: string, by: Author) => void;
  now?: () => number;
}

const privateFile = (d: Pick<ShelfDeps, "dataDir">) => path.join(d.dataDir, "shelves-private.json");
const rootKey = (root: string) => path.resolve(root).toLowerCase();

export function buildShelves(deps: Pick<ShelfDeps, "library" | "dataDir" | "now">, root: string, viewer: Viewer): ShelfView {
  const now = deps.now?.() ?? Date.now();
  const docs = collect(root, deps.library, viewer);
  const shared = cleanMoves(readJsonFile(sharedFile(root))?.moves);
  const priv = cleanMoves(readJsonFile(privateFile(deps))?.[rootKey(root)]);
  const fixed = fixedItems(root);
  const known = new Set(fixed.map((f) => f.id));
  const dup = duplicates(docs);
  const used = new Map<string, number>();
  const items = docs.map((d): ShelfItem => {
    const auto = classify({ ref: d.ref, title: d.title, tags: d.lib?.tags });
    const move = d.lib && d.lib.visibility !== "team" ? priv[d.key] : shared[d.key];
    const shelf = move?.shelf ?? auto.shelf;
    const refs = d.ref === ".devhub/charter.md" ? [] : [...new Set([...d.text.matchAll(/(?<![A-Za-z0-9])F\d{1,3}(?![A-Za-z0-9])/g)].map((m) => m[0]))].filter((x) => known.has(x));
    for (const f of refs) used.set(f, (used.get(f) ?? 0) + 1);
    const ageDays = d.at ? Math.max(0, Math.floor((now - d.at) / DAY)) : 0;
    const limit = staleAfter(shelf);
    const record = /^\.devhub\/(reports|handoffs|decisions|minutes|agenda)\//.test(d.ref ?? "");
    return {
      key: d.key,
      title: d.title,
      ref: d.ref,
      libraryId: d.lib?.id ?? null,
      visibility: d.lib?.visibility ?? "team",
      shelf,
      reason: move ? `${move.by || "사람"}이(가) 옮김` : auto.reason,
      moved: move ? { by: move.by, at: move.at } : null,
      at: d.at,
      ageDays,
      stale: !record && limit !== null && ageDays > limit,
      fixed: refs.sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))),
      duplicates: dup.get(d.key) ?? [],
    };
  });
  const shelves = SHELVES.map((s) => ({ ...s, items: items.filter((i) => i.shelf === s.id).sort((a, b) => b.at - a.at || a.title.localeCompare(b.title)) }));
  const hints = shelves.filter((s) => !s.items.length).map((s) => `${s.name}: ${s.empty}`);
  const alone = fixed.filter((f) => !used.get(f.id)).map((f) => f.id);
  if (alone.length) hints.push(`확정 기획 ${alone.slice(0, 8).join(", ")}을(를) 말하는 문서가 없습니다. 관련 문서에 번호를 적으면 이어집니다.`);
  return { root, shelves, fixed: fixed.map((f) => ({ ...f, items: used.get(f.id) ?? 0 })), hints, total: items.length };
}

/** A person moves items to a shelf ("auto" puts them back under the rules). */
export function moveItems(deps: Pick<ShelfDeps, "library" | "dataDir" | "now">, root: string, keys: unknown, shelf: unknown, by: Author, viewer: Viewer): number {
  if (by.kind !== "person") throw new RunnerError("level_forbidden", "서가 옮기기는 사람만 할 수 있습니다");
  if (shelf !== "auto" && !SHELF_IDS.has(String(shelf))) throw new RunnerError("bad_request", `서가는 ${[...SHELF_IDS].join(", ")}, auto 중 하나`);
  const want = Array.isArray(keys) ? [...new Set(keys.filter((k): k is string => typeof k === "string"))].slice(0, 200) : [];
  if (!want.length) throw new RunnerError("bad_request", "옮길 항목을 고르세요");
  const seen = new Map(collect(root, deps.library, viewer).map((d) => [d.key, d]));
  for (const k of want) if (!seen.has(k)) throw new RunnerError("not_found", "그 항목이 없습니다");
  const sharedRaw = readJsonFile(sharedFile(root));
  const privRaw = readJsonFile(privateFile(deps));
  // Never overwrite a file that cannot be read (a merge conflict left in it, say): that would drop the team's moves.
  if (sharedRaw === null) throw new RunnerError("bad_request", ".devhub/shelves.json을 읽을 수 없습니다. 병합 충돌이 남았는지 확인하세요");
  const shared = cleanMoves(sharedRaw.moves);
  const privAll = (privRaw ?? {}) as Record<string, unknown>;
  const priv = cleanMoves(privAll[rootKey(root)]);
  const before = JSON.stringify(sorted(shared));
  const move: Move = { shelf: shelf as ShelfId, by: by.name.slice(0, 60), at: deps.now?.() ?? Date.now() };
  for (const k of want) {
    const lib = seen.get(k)!.lib;
    delete shared[k];
    delete priv[k];
    if (shelf !== "auto") (lib && lib.visibility !== "team" ? priv : shared)[k] = move;
  }
  // An item that was shared with the team and is not any more leaves the shared file too.
  const team = new Set((deps.library?.list(root, OWNER) ?? []).filter((i) => i.visibility === "team").map((i) => `lib:${i.id}`));
  for (const k of Object.keys(shared)) if (k.startsWith("lib:") && !team.has(k)) delete shared[k];
  if (JSON.stringify(sorted(shared)) !== before) writeJsonAtomic(sharedFile(root), { moves: sorted(shared) });
  writeJsonAtomic(privateFile(deps), { ...privAll, [rootKey(root)]: sorted(priv) });
  return want.length;
}

/** The table of contents as markdown. Only what the whole team already sees: it may be committed or given to an AI. */
export function shelfIndexMd(view: ShelfView): string {
  const esc = (s: string) => s.replace(/[[\]\n]/g, " ").trim();
  const lines = [`# 지식 서가 목차`, "", "DevHub가 만든 목차입니다. 고치지 말고 서가 화면에서 옮기세요.", ""];
  if (view.fixed.length) lines.push("## 확정 기획", "", ...view.fixed.map((f) => `- ${f.id} ${f.text} (관련 글 ${f.items}개)`), "");
  for (const s of view.shelves) {
    const items = s.items.filter((i) => i.visibility === "team");
    lines.push(`## ${s.name}`, "", `${s.about}`, "");
    if (!items.length) lines.push(`(비어 있음) ${s.empty}`);
    for (const i of items) {
      const to = i.ref ?? `.devhub/library/${i.libraryId}.md`;
      const notes = [i.fixed.join(", "), i.stale ? `${i.ageDays}일 동안 안 바뀜` : ""].filter(Boolean).join(" · ");
      lines.push(`- [${esc(i.title)}](../${to.replace(/ /g, "%20")})${notes ? ` · ${notes}` : ""}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

export async function shelfRoutes(deps: ShelfDeps, method: string, route: string, url: URL, readJson: ReadJson, by: Author, viewer: Viewer): Promise<{ status: number; body: unknown } | null> {
  if (route !== "/shelves" && !route.startsWith("/shelves/")) return null;
  const rootOf = (v: unknown) => {
    if (typeof v !== "string" || !v.trim()) throw new RunnerError("bad_request", "cwd required");
    return deps.resolveRoot(v);
  };
  if (route === "/shelves" && method === "GET") return { status: 200, body: buildShelves(deps, rootOf(url.searchParams.get("cwd")), viewer) };
  if (route === "/shelves/index" && method === "GET") return { status: 200, body: { markdown: indexFor(deps, rootOf(url.searchParams.get("cwd"))) } };
  if (method !== "POST" || (route !== "/shelves/move" && route !== "/shelves/index")) return null;
  const b = ((await readJson(32_000)) ?? {}) as Record<string, unknown>;
  const root = rootOf(b.root);
  if (route === "/shelves/move") {
    const n = moveItems(deps, root, b.keys, b.shelf, by, viewer);
    deps.log?.(`서가 옮김: ${n}개 → ${b.shelf === "auto" ? "규칙대로" : shelfName(b.shelf as ShelfId)}`, by);
    return { status: 200, body: buildShelves(deps, root, viewer) };
  }
  const file = path.join(root, ".devhub", "shelves.md");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, indexFor(deps, root), "utf8");
  deps.log?.("서가 목차를 저장소에 씀", by);
  return { status: 200, body: { file: posix(path.relative(root, file)) } };
}

/** Built with a viewer who has no account name, so private and people-only items are not even read (counts included). */
const TEAM_VIEWER: Viewer = { name: null, owner: false };
const indexFor = (deps: ShelfDeps, root: string) => shelfIndexMd(buildShelves(deps, root, TEAM_VIEWER));
