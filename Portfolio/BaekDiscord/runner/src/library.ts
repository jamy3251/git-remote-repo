import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { KnowledgeChunk } from "./protocol.js";
import { chunkMarkdown } from "./knowledge.js";
import { extractText, type ExtractOptions, type NotionPage } from "./extract.js";
import { RunnerError } from "./errors.js";

/**
 * 자료실: documents the team already has, read once and kept as text (docs/designs/devhub-library-agents.md §1).
 *
 * One choice per item decides who sees it:
 * - private: this PC only (dataDir/library), the owner of the runner.
 * - people: this PC, and the named accounts when they come in with their own token.
 * - team: the repository (<root>/.devhub/library), so a commit shares it with everyone who has the repository.
 * Changing the choice moves the text between the two places.
 */

export type Visibility = "private" | "team" | "people";
export const VISIBILITIES: Visibility[] = ["private", "team", "people"];
export const VISIBILITY_LABEL: Record<Visibility, string> = { private: "나만", team: "팀", people: "사람 지정" };
export type LibrarySource = "file" | "notion" | "paste" | "url";

export interface LibraryItem {
  id: string;
  /** Project the item belongs to (absolute path). */
  root: string;
  title: string;
  source: LibrarySource;
  /** File path, Notion page id/url or web address it came from (for re-import); empty for a paste. */
  origin: string;
  format: string;
  method: string;
  chars: number;
  warnings: string[];
  sha256: string;
  version: number;
  visibility: Visibility;
  people: string[];
  tags: string[];
  addedBy: string;
  addedAt: number;
  updatedAt: number;
  updatedBy: string;
}

/** Who is looking: the runner's owner (sees everything) or a person with an account. */
export interface Viewer {
  name: string | null;
  owner: boolean;
}

export const OWNER: Viewer = { name: null, owner: true };

export function canSee(item: Pick<LibraryItem, "visibility" | "people">, viewer: Viewer): boolean {
  if (viewer.owner) return true;
  if (item.visibility === "team") return true;
  if (item.visibility === "people" && viewer.name) {
    const me = viewer.name.trim().toLowerCase();
    return item.people.some((p) => p.trim().toLowerCase() === me);
  }
  return false;
}

export type AddSource =
  | { kind: "file"; path: string }
  | { kind: "paste"; text: string; format?: string }
  | { kind: "notion"; page: NotionPage }
  | { kind: "url"; url: string; text: string; format?: string };

export interface AddInput {
  root: string;
  by: string;
  source: AddSource;
  title?: string;
  visibility?: Visibility;
  people?: string[];
  tags?: string[];
}

export interface AddResult {
  item: LibraryItem;
  /** created: new item; updated: same origin, new text (version + 1); unchanged: nothing new. */
  status: "created" | "updated" | "unchanged";
}

const TEAM_DIR = path.join(".devhub", "library");
const MAX_TITLE = 160;
const sha = (t: string) => crypto.createHash("sha256").update(t, "utf8").digest("hex");
const newId = () => `lb-${crypto.randomBytes(6).toString("hex").slice(0, 8)}`;
const norm = (p: string) => path.resolve(p).replace(/[\\/]+$/, "").toLowerCase();
const cleanList = (v: unknown, max = 40): string[] =>
  Array.isArray(v)
    ? [...new Set(v.map((x) => String(x ?? "").trim().slice(0, 60)).filter(Boolean))].slice(0, max)
    : [];

function writeAtomic(file: string, body: string, mode?: number) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, body, { encoding: "utf8", ...(mode ? { mode } : {}) });
  fs.renameSync(tmp, file);
}

function readIndex(file: string): LibraryItem[] {
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8")) as { items?: LibraryItem[] };
    return Array.isArray(j.items) ? j.items : [];
  } catch {
    return [];
  }
}

export interface LibraryDeps {
  dataDir: string;
  extract?: ExtractOptions;
  now?: () => number;
}

export class Library {
  private readonly privDir: string;
  private readonly now: () => number;

  constructor(private readonly d: LibraryDeps) {
    this.privDir = path.join(d.dataDir, "library");
    this.now = d.now ?? Date.now;
  }

  // ---------- storage ----------

  private privIndexFile() {
    return path.join(this.privDir, "index.json");
  }
  private teamIndexFile(root: string) {
    return path.join(root, TEAM_DIR, "index.json");
  }
  private dirOf(item: Pick<LibraryItem, "visibility" | "root">) {
    return item.visibility === "team" ? path.join(item.root, TEAM_DIR) : this.privDir;
  }
  private textFile(item: Pick<LibraryItem, "id" | "visibility" | "root">) {
    return path.join(this.dirOf(item), `${item.id}.md`);
  }
  private savePriv(items: LibraryItem[]) {
    writeAtomic(this.privIndexFile(), JSON.stringify({ items }, null, 2), 0o600);
  }
  private saveTeam(root: string, items: LibraryItem[]) {
    // Paths on this PC stay off the shared index: the root is implied by where the file is.
    writeAtomic(this.teamIndexFile(root), JSON.stringify({ items: items.map((i) => ({ ...i, root: "", origin: i.source === "file" ? path.basename(i.origin) : i.origin })) }, null, 2));
  }
  private teamItems(root: string): LibraryItem[] {
    return readIndex(this.teamIndexFile(root)).map((i) => ({ ...i, root: path.resolve(root) }));
  }
  private privItems(): LibraryItem[] {
    return readIndex(this.privIndexFile());
  }
  /** Every item of a project, before any visibility filter. */
  private all(root: string): LibraryItem[] {
    const r = norm(root);
    return [...this.teamItems(root), ...this.privItems().filter((i) => norm(i.root) === r)];
  }
  private store(item: LibraryItem, text: string) {
    const file = this.textFile(item);
    writeAtomic(file, text, item.visibility === "team" ? undefined : 0o600);
    if (item.visibility === "team") this.saveTeam(item.root, [...this.teamItems(item.root).filter((i) => i.id !== item.id), item]);
    else this.savePriv([...this.privItems().filter((i) => i.id !== item.id), item]);
  }
  private drop(item: LibraryItem) {
    fs.rmSync(this.textFile(item), { force: true });
    if (item.visibility === "team") this.saveTeam(item.root, this.teamItems(item.root).filter((i) => i.id !== item.id));
    else this.savePriv(this.privItems().filter((i) => i.id !== item.id));
  }
  private findAny(id: string, root?: string): LibraryItem | null {
    const p = this.privItems().find((i) => i.id === id);
    if (p) return p;
    return root ? (this.teamItems(root).find((i) => i.id === id) ?? null) : null;
  }

  // ---------- API ----------

  async add(input: AddInput): Promise<AddResult> {
    const root = path.resolve(input.root);
    const visibility: Visibility = VISIBILITIES.includes(input.visibility as Visibility) ? (input.visibility as Visibility) : "private";
    const people = cleanList(input.people);
    if (visibility === "people" && !people.length) throw new RunnerError("bad_request", "사람 지정에는 볼 사람 이름이 하나 이상 필요합니다");
    let text = "";
    let title = "";
    let format = "md";
    let method = "plain";
    let warnings: string[] = [];
    let origin = "";
    const src = input.source;
    if (src.kind === "file") {
      if (!fs.existsSync(src.path)) throw new RunnerError("bad_request", `파일이 없습니다: ${path.basename(src.path)}`);
      const x = await extractText(src.path, this.d.extract);
      text = x.text;
      format = x.format;
      method = x.method;
      warnings = x.warnings;
      title = x.meta.title ?? path.basename(src.path, path.extname(src.path));
      origin = path.resolve(src.path);
    } else if (src.kind === "notion") {
      text = src.page.markdown;
      title = src.page.title;
      format = "notion";
      method = "notion-api";
      origin = src.page.url ?? `notion:${src.page.id}`;
    } else {
      text = String(src.text ?? "")
        .replace(/\r/g, "")
        .trim();
      format = src.format ?? "md";
      method = src.kind;
      origin = src.kind === "url" ? src.url : "";
      title = /^#\s+(.+)$/m.exec(text)?.[1]?.trim() ?? text.split("\n")[0]?.slice(0, 80) ?? "";
    }
    if (!text.trim()) {
      if (src.kind !== "file") throw new RunnerError("bad_request", "넣을 글이 비어 있습니다");
      warnings = [...warnings, "읽은 글이 없습니다"];
    }
    title = (input.title?.trim() || title || "제목 없음").slice(0, MAX_TITLE);
    const hash = sha(text);
    const now = this.now();
    const existing = this.all(root);
    // Same origin: a new version if the text changed. Same text without an origin (a paste twice): the same item.
    const same = existing.find((i) => {
      // The shared index keeps only a file's name (paths are this PC's business).
      if (origin && i.origin) return i.origin === origin || (i.visibility === "team" && i.source === "file" && src.kind === "file" && path.basename(i.origin) === path.basename(origin));
      return !origin && !i.origin && i.sha256 === hash;
    });
    if (same) {
      if (same.sha256 === hash) return { item: same, status: "unchanged" };
      const updated: LibraryItem = { ...same, title: input.title?.trim() ? title : same.title, format, method, chars: text.length, warnings, sha256: hash, version: same.version + 1, updatedAt: now, updatedBy: input.by };
      this.store(updated, text);
      return { item: updated, status: "updated" };
    }
    const item: LibraryItem = {
      id: newId(),
      root,
      title,
      source: src.kind,
      origin,
      format,
      method,
      chars: text.length,
      warnings,
      sha256: hash,
      version: 1,
      visibility,
      people: visibility === "people" ? people : [],
      tags: cleanList(input.tags, 12),
      addedBy: input.by,
      addedAt: now,
      updatedAt: now,
      updatedBy: input.by,
    };
    this.store(item, text);
    return { item, status: "created" };
  }

  list(root: string, viewer: Viewer): LibraryItem[] {
    return this.all(root)
      .filter((i) => canSee(i, viewer))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  get(root: string, id: string, viewer: Viewer): { item: LibraryItem; text: string } | null {
    const item = this.all(root).find((i) => i.id === id);
    if (!item || !canSee(item, viewer)) return null;
    let text = "";
    try {
      text = fs.readFileSync(this.textFile(item), "utf8");
    } catch {
      text = "";
    }
    return { item, text };
  }

  /** Changes who sees several items at once; moving to or from "team" moves the text into or out of the repository. */
  setVisibility(root: string, ids: string[], visibility: Visibility, people: string[], by: string): LibraryItem[] {
    if (!VISIBILITIES.includes(visibility)) throw new RunnerError("bad_request", `공개 범위는 ${VISIBILITIES.join(", ")} 중 하나`);
    const names = cleanList(people);
    if (visibility === "people" && !names.length) throw new RunnerError("bad_request", "사람 지정에는 볼 사람 이름이 하나 이상 필요합니다");
    const out: LibraryItem[] = [];
    for (const id of ids) {
      const item = this.all(root).find((i) => i.id === id);
      if (!item) throw new RunnerError("not_found", `자료가 없습니다: ${id}`);
      let text = "";
      try {
        text = fs.readFileSync(this.textFile(item), "utf8");
      } catch {
        text = "";
      }
      const next: LibraryItem = { ...item, visibility, people: visibility === "people" ? names : [], updatedAt: this.now(), updatedBy: by };
      this.drop(item);
      this.store(next, text);
      out.push(next);
    }
    return out;
  }

  remove(root: string, id: string): void {
    const item = this.all(root).find((i) => i.id === id) ?? this.findAny(id, root);
    if (!item) throw new RunnerError("not_found", `자료가 없습니다: ${id}`);
    this.drop(item);
  }

  /** The viewer's items as knowledge chunks: searched with the rest of the project's knowledge. */
  chunksFor(root: string, viewer: Viewer): KnowledgeChunk[] {
    const out: KnowledgeChunk[] = [];
    for (const item of this.list(root, viewer)) {
      const got = this.get(root, item.id, viewer);
      if (!got?.text) continue;
      const parts = chunkMarkdown(got.text, { kind: "doc", ref: `library/${item.id}`, at: item.updatedAt });
      // A short note has no section long enough to be a chunk: it is one chunk as a whole.
      if (!parts.length) parts.push({ id: `library/${item.id}#0`, kind: "doc", ref: `library/${item.id}`, title: item.id, text: got.text.slice(0, 2400), at: item.updatedAt });
      for (const c of parts) out.push({ ...c, id: `library#${item.id}#${c.id.split("#").pop()}`, title: c.title === `${item.id}` || c.title === "library" ? item.title : `${item.title}: ${c.title}` });
    }
    return out;
  }
}
