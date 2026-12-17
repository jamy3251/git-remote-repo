import fs from "node:fs";
import path from "node:path";
import type { KnowledgeChunk, KnowledgeHit, KnowledgeKind, KnowledgeStatus } from "./protocol.js";
import { git } from "./snapshot.js";
import type { Brain } from "./supervisor/brain.js";
import { readMemory } from "./memory.js";
import { redactSecrets } from "./security.js";

/**
 * 프로젝트 지식화: what a project knows, gathered from what it already has, so that people and AIs
 * ask one place instead of rereading everything.
 *
 * Sources: README / CLAUDE.md / AGENTS.md / docs, team memory (.devhub/memory.md), handoffs, change
 * reports, minutes, shared skills, the playbook, commit history and the runner's work log. Each is cut
 * by heading into chunks and searched with word + two-letter (Korean) terms, BM25 scoring.
 *
 * The index is a cache in the runner's data folder; the wiki (.devhub/wiki.md) is the shareable result:
 * a page the judgment engine writes from the chunks, with every claim pointing at its source.
 */

const MAX_FILE = 200_000;
const MAX_CHUNK = 1600;
const MAX_DOCS = 400;
const WIKI_FILE = path.join(".devhub", "wiki.md");
const TOP_FILES = ["README.md", "CLAUDE.md", "AGENTS.md", "TODOS.md", "CHANGELOG.md"];

export interface KnowledgeIndex {
  root: string;
  at: number;
  chunks: KnowledgeChunk[];
}

/** Words (latin/number runs) plus overlapping two-letter pieces of Hangul runs. */
export function terms(text: string): string[] {
  const out: string[] = [];
  const low = text.toLowerCase();
  for (const m of low.matchAll(/[a-z0-9_]{2,40}/g)) out.push(m[0]);
  for (const m of low.matchAll(/[가-힣]+/g)) {
    const w = m[0];
    if (w.length === 1) continue;
    for (let i = 0; i + 2 <= w.length; i++) out.push(w.slice(i, i + 2));
  }
  return out;
}

/** Cut markdown at headings; long sections are cut again at blank lines. */
export function chunkMarkdown(text: string, base: { kind: KnowledgeKind; ref: string; at: number }): KnowledgeChunk[] {
  const out: KnowledgeChunk[] = [];
  const lines = text.replace(/\r/g, "").split("\n");
  let title = path.posix.basename(base.ref);
  let buf: string[] = [];
  let inCode = false;
  const flush = () => {
    const body = buf.join("\n").trim();
    buf = [];
    if (body.length < 20) return;
    const parts: string[] = [];
    let cur = "";
    for (const para of body.split(/\n\s*\n/)) {
      if (cur && cur.length + para.length > MAX_CHUNK) {
        parts.push(cur);
        cur = "";
      }
      cur = cur ? `${cur}\n\n${para}` : para;
    }
    if (cur) parts.push(cur);
    for (const p of parts) out.push({ id: `${base.ref}#${out.length}`, kind: base.kind, ref: base.ref, title, text: redactSecrets(p.slice(0, MAX_CHUNK * 1.5)), at: base.at });
  };
  for (const line of lines) {
    if (/^```/.test(line)) inCode = !inCode;
    const h = !inCode && /^(#{1,4})\s+(.+)/.exec(line);
    if (h) {
      flush();
      title = h[2].trim().slice(0, 120);
      continue;
    }
    buf.push(line);
  }
  flush();
  return out;
}

const mtime = (f: string) => {
  try {
    return fs.statSync(f).mtimeMs;
  } catch {
    return 0;
  }
};
const readText = (f: string): string | null => {
  try {
    if (fs.statSync(f).size > MAX_FILE) return null;
    return fs.readFileSync(f, "utf8");
  } catch {
    return null;
  }
};
/** Folders that hold generated or third-party text, never the project's own knowledge. */
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "out", "coverage", "target", "vendor", "venv", "__pycache__", "bin", "obj", "Library", "Temp"]);
/** Markdown that names how to work here: read first when the cap cuts the rest. */
const GUIDE_RE = /(^|\/)(readme|claude|agents|design|contributing|architecture|changelog|todos?)\.md$/i;

/**
 * Every other markdown file of the project (outside docs/ and .devhub/, which have their own kinds):
 * sub-folder READMEs, web/AGENTS.md, DESIGN.md and the like. In a repository git decides (tracked plus
 * untracked-but-not-ignored, so ignored copies stay out); elsewhere a walk that skips build folders.
 * Guides and shallow files come first, so the cap drops deep notes, not the instructions.
 */
export function extraMarkdown(root: string, max = MAX_DOCS): string[] {
  const seen = new Set<string>();
  let rels: string[] | null = null;
  const r = git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "*.md", "*.MD", "*.markdown"]);
  if (r.ok) rels = r.out.split("\0").filter(Boolean).map((f) => f.replace(/\\/g, "/"));
  else rels = listMd(root, 6).map((f) => path.relative(root, f).split(path.sep).join("/"));
  const out: string[] = [];
  for (const rel of rels) {
    const parts = rel.split("/");
    if (parts.length === 1 && TOP_FILES.includes(parts[0])) continue;
    if (parts[0] === "docs" || parts.some((x) => x.startsWith(".") || SKIP_DIRS.has(x))) continue;
    const key = rel.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(rel);
  }
  const rank = (f: string) => (GUIDE_RE.test(f) ? 0 : 1) * 100 + f.split("/").length;
  return out.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).slice(0, max).map((f) => path.join(root, f));
}

const listMd = (dir: string, depth = 3): string[] => {
  const out: string[] = [];
  const walk = (d: string, n: number) => {
    let ents: fs.Dirent[] = [];
    try {
      ents = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      if (e.name.startsWith(".") && e.name !== ".devhub") continue;
      if (SKIP_DIRS.has(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory() && n < depth) walk(p, n + 1);
      else if (e.isFile() && /\.md$/i.test(e.name)) out.push(p);
    }
  };
  walk(dir, 0);
  return out;
};

export interface GatherOptions {
  playbookDir?: string | null;
  worklog?: Array<{ name: string; cwd: string; endedAt: number; summary?: string | null; status?: string | null; goal?: string | null; prompt?: string | null }>;
}

/** Everything the project knows, as chunks. Never throws: a missing source is just absent. */
export function gather(root: string, o: GatherOptions = {}): KnowledgeChunk[] {
  const chunks: KnowledgeChunk[] = [];
  const rel = (f: string) => path.relative(root, f).split(path.sep).join("/");
  const addFile = (f: string, kind: KnowledgeKind) => {
    const t = readText(f);
    if (t) chunks.push(...chunkMarkdown(t, { kind, ref: rel(f), at: mtime(f) }));
  };
  for (const n of TOP_FILES) if (fs.existsSync(path.join(root, n))) addFile(path.join(root, n), n === "README.md" ? "readme" : "doc");
  const docs = listMd(path.join(root, "docs")).slice(0, MAX_DOCS);
  for (const f of docs) addFile(f, /decision|adr/i.test(f) ? "decision" : "doc");
  // Markdown elsewhere in the project: sub-folder READMEs and agent guides, design notes.
  for (const f of extraMarkdown(root)) addFile(f, /(^|[\\/])readme\.md$/i.test(f) ? "readme" : /decision|adr/i.test(f) ? "decision" : "doc");
  // 자료실: documents the team put in for everyone (.devhub/library). Private and people-only ones stay out of this shared index.
  for (const f of listMd(path.join(root, ".devhub", "library"), 0)) addFile(f, "doc");
  for (const f of listMd(path.join(root, ".devhub", "handoffs"), 0)) addFile(f, "handoff");
  for (const f of listMd(path.join(root, ".devhub", "minutes"), 0)) addFile(f, "minutes");
  for (const f of listMd(path.join(root, ".devhub", "research"), 0)) addFile(f, "research");
  if (fs.existsSync(path.join(root, WIKI_FILE))) addFile(path.join(root, WIKI_FILE), "wiki");
  // Team memory: only confirmed entries count as knowledge; proposals are not yet agreed.
  // What the team fixed (기획 기준), what it voted on (안건), and problems it worked through (트러블슈팅 노트).
  addFile(path.join(root, ".devhub", "charter.md"), "decision");
  const under = (dir: string) => {
    try {
      return fs.readdirSync(path.join(root, ".devhub", dir)).slice(0, 300);
    } catch {
      return [];
    }
  };
  for (const id of under("agenda")) {
    try {
      const a = JSON.parse(readText(path.join(root, ".devhub", "agenda", id, "agenda.json")) ?? "null") as { title: string; why: string; state: string; at: number; result: { text: string; why: string; at: number } | null } | null;
      if (a?.state === "closed" && a.result) chunks.push({ id: `agenda#${id}`, kind: "decision", ref: `.devhub/agenda/${id}`, title: `투표로 정함: ${a.title}`, text: `${a.result.text}\n${a.result.why}\n${a.why}`.slice(0, MAX_CHUNK), at: a.result.at });
    } catch {
      /* broken agenda */
    }
  }
  for (const id of under("trouble")) addFile(path.join(root, ".devhub", "trouble", id, "note.md"), "playbook");
  for (const m of readMemory(root)) {
    if (m.state !== "confirmed") continue;
    chunks.push({ id: `memory#${m.id}`, kind: m.kind === "decision" ? "decision" : "memory", ref: ".devhub/memory.md", title: m.topic || "팀 기억", text: m.text, at: m.confirmedAt ?? m.proposedAt });
  }
  // Change reports: what changed and why, as the team agreed.
  try {
    for (const id of fs.readdirSync(path.join(root, ".devhub", "reports"))) {
      const raw = readText(path.join(root, ".devhub", "reports", id, "report.json"));
      if (!raw) continue;
      try {
        const r = JSON.parse(raw) as { id: string; title: string; summary?: string; files?: Array<{ path: string; what?: string; why?: string }>; createdAt?: number; status?: string };
        const text = [r.summary ?? "", ...(r.files ?? []).map((f) => `${f.path}: ${f.what ?? ""} ${f.why ?? ""}`)].join("\n").trim();
        if (text) chunks.push({ id: `report#${r.id}`, kind: "report", ref: `.devhub/reports/${r.id}`, title: `${r.title} (${r.status ?? ""})`, text: text.slice(0, MAX_CHUNK), at: r.createdAt ?? 0 });
      } catch {
        /* broken report */
      }
    }
  } catch {
    /* no reports */
  }
  // Shared skills: current version text.
  try {
    const reg = JSON.parse(readText(path.join(root, ".devhub", "skills", "registry.json")) ?? "{}") as { skills?: Array<{ name: string; description?: string; current?: number | null }> };
    for (const s of reg.skills ?? []) {
      if (!s.current) continue;
      const t = readText(path.join(root, ".devhub", "skills", s.name, `v${s.current}.md`));
      if (t) chunks.push(...chunkMarkdown(t, { kind: "skill", ref: `.devhub/skills/${s.name}`, at: 0 }).map((c) => ({ ...c, title: `스킬 ${s.name}: ${c.title}` })));
    }
  } catch {
    /* no skills */
  }
  if (o.playbookDir) for (const f of listMd(o.playbookDir, 0)) {
    const t = readText(f);
    if (t) chunks.push(...chunkMarkdown(t, { kind: "playbook", ref: `playbook/${path.basename(f)}`, at: mtime(f) }));
  }
  // Commit history: subjects and bodies, grouped by week so a search finds "when did we do X".
  try {
    // "-- .": only this folder, so a project inside a bigger repository gets its own history.
    const log = git(root, ["log", "-n", "400", "--no-merges", "--format=%x1e%ct%x1f%h%x1f%an%x1f%s%x1f%b", "--", "."]).out;
    const weeks = new Map<number, string[]>();
    for (const rec of log.split("\x1e")) {
      const [ct, h, an, s, b] = rec.split("\x1f");
      if (!h) continue;
      const t = Number(ct) * 1000;
      const w = Math.floor(t / (7 * 86_400_000));
      const body = (b ?? "").split("\n").filter((l) => l.trim() && !/^(Co-Authored-By|DevHub-Report|Reviewed-by):/i.test(l)).slice(0, 3).join(" ");
      weeks.set(w, [...(weeks.get(w) ?? []), `${h} ${an}: ${s}${body ? ` (${body.slice(0, 200)})` : ""}`]);
    }
    for (const [w, ls] of weeks) {
      const at = w * 7 * 86_400_000;
      const d = new Date(at).toISOString().slice(0, 10);
      for (let i = 0; i < ls.length; i += 25) chunks.push({ id: `git#${w}-${i}`, kind: "commit", ref: "git", title: `${d} 주의 커밋`, text: redactSecrets(ls.slice(i, i + 25).join("\n")), at });
    }
  } catch {
    /* not a repository */
  }
  for (const e of o.worklog ?? []) {
    const text = [e.goal ?? e.prompt?.slice(0, 300), e.summary].filter(Boolean).join("\n");
    if (text.length < 20) continue;
    chunks.push({ id: `worklog#${e.name}-${e.endedAt}`, kind: "worklog", ref: "worklog", title: `작업 ${e.name} (${e.status ?? ""})`, text: redactSecrets(text.slice(0, MAX_CHUNK)), at: e.endedAt });
  }
  return chunks;
}

/** BM25 over the chunks. Titles count twice; newer chunks win a tie. */
export function search(chunks: KnowledgeChunk[], query: string, limit = 8, kinds?: KnowledgeKind[] | null): KnowledgeHit[] {
  const q = [...new Set(terms(query))];
  if (!q.length) return [];
  const pool = kinds?.length ? chunks.filter((c) => kinds.includes(c.kind)) : chunks;
  const docs = pool.map((c) => {
    const tf = new Map<string, number>();
    for (const t of [...terms(c.title), ...terms(c.title), ...terms(c.text)]) tf.set(t, (tf.get(t) ?? 0) + 1);
    let len = 0;
    for (const v of tf.values()) len += v;
    return { c, tf, len };
  });
  const N = docs.length || 1;
  const avg = docs.reduce((s, d) => s + d.len, 0) / N || 1;
  const df = new Map<string, number>();
  for (const t of q) df.set(t, docs.filter((d) => d.tf.has(t)).length);
  const k1 = 1.2;
  const b = 0.75;
  const hits: KnowledgeHit[] = [];
  for (const d of docs) {
    let s = 0;
    let matched = 0;
    for (const t of q) {
      const f = d.tf.get(t);
      if (!f) continue;
      matched++;
      const n = df.get(t) ?? 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      s += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.len) / avg));
    }
    // Most query terms should appear: a single shared syllable pair is noise.
    if (matched < Math.max(1, Math.ceil(q.length * 0.3))) continue;
    hits.push({ ...d.c, score: Math.round(s * 100) / 100 });
  }
  return hits.sort((a, b2) => b2.score - a.score || b2.at - a.at).slice(0, limit);
}

export const ASK_SYSTEM = `너는 한 소프트웨어 프로젝트의 사서다. 주어진 자료 조각만 근거로 한국어로 짧게 답한다.
- 자료에 없는 것은 "자료에 없음"이라고 말한다. 추측하지 않는다.
- 문장마다 근거 조각 번호를 [1]처럼 붙인다.
- 팀 기억·결정·보고서가 문서와 다르면 더 최근 것을 따르고 다르다고 말한다.
- 5문장 이내. 쉬운 말.`;

export const WIKI_SYSTEM = `너는 한 소프트웨어 프로젝트의 지식 정리 담당이다. 주어진 자료 조각만으로 새로 온 사람(사람이든 AI든)이 첫날 읽을 프로젝트 안내 페이지를 한국어 마크다운으로 쓴다.
절은 정확히 다음 순서: "## 무엇을 하는 프로젝트", "## 구조", "## 정해진 결정과 규칙", "## 자주 막히는 곳", "## 용어", "## 지금 진행 중", "## 출처".
- 각 항목 끝에 근거 조각 번호를 [3]처럼 단다. 자료에 없는 것은 쓰지 않는다.
- 짧은 글머리표. 홍보 문구·이모지 금지. 쉬운 말.
- "## 출처"에는 쓴 번호와 그 ref만 적는다.`;

export function heuristicWiki(name: string, chunks: KnowledgeChunk[]): string {
  const pick = (k: KnowledgeKind[], n: number) => chunks.filter((c) => k.includes(c.kind)).sort((a, b) => b.at - a.at).slice(0, n);
  const first = (c: KnowledgeChunk) => c.text.split("\n").find((l) => l.trim().length > 10)?.trim().slice(0, 160) ?? "";
  const sect = (title: string, list: KnowledgeChunk[]) => [`## ${title}`, ...(list.length ? list.map((c) => `- ${c.title}: ${first(c)} (${c.ref})`) : ["- 자료 없음"]), ""];
  return [
    `# ${name} 안내`,
    "",
    "> 판단 엔진 없이 규칙으로 모았습니다. 엔진을 켜고 다시 쓰면 문장으로 정리됩니다.",
    "",
    ...sect("무엇을 하는 프로젝트", pick(["readme"], 3)),
    ...sect("정해진 결정과 규칙", pick(["decision", "memory"], 10)),
    ...sect("자주 막히는 곳", pick(["playbook"], 6)),
    ...sect("지금 진행 중", pick(["handoff", "minutes", "report"], 6)),
    ...sect("최근 커밋", pick(["commit"], 2)),
  ].join("\n");
}

export class KnowledgeStore {
  private cache = new Map<string, KnowledgeIndex>();

  constructor(
    private o: { dir: string; brain: Brain | null; playbookDir?: string | null; worklog?: (root: string) => GatherOptions["worklog"]; saver?: () => boolean },
  ) {}

  private file(root: string) {
    return path.join(this.o.dir, `${Buffer.from(root).toString("base64url").slice(0, 120)}.json`);
  }

  index(root: string, force = false): KnowledgeIndex {
    const hit = this.cache.get(root);
    if (hit && !force && Date.now() - hit.at < 10 * 60_000) return hit;
    if (!force && !hit) {
      try {
        const disk = JSON.parse(fs.readFileSync(this.file(root), "utf8")) as KnowledgeIndex;
        if (Date.now() - disk.at < 10 * 60_000) {
          this.cache.set(root, disk);
          return disk;
        }
      } catch {
        /* build */
      }
    }
    const idx: KnowledgeIndex = { root, at: Date.now(), chunks: gather(root, { playbookDir: this.o.playbookDir, worklog: this.o.worklog?.(root) }) };
    this.cache.set(root, idx);
    try {
      fs.mkdirSync(this.o.dir, { recursive: true });
      fs.writeFileSync(this.file(root), JSON.stringify(idx), "utf8");
    } catch {
      /* cache only */
    }
    return idx;
  }

  status(root: string): KnowledgeStatus {
    const idx = this.index(root);
    const byKind: Record<string, number> = {};
    for (const c of idx.chunks) byKind[c.kind] = (byKind[c.kind] ?? 0) + 1;
    const wikiPath = path.join(root, WIKI_FILE);
    let wikiAt: number | null = null;
    let wikiBy: KnowledgeStatus["wikiBy"] = null;
    let commitsSinceWiki = 0;
    const w = readText(wikiPath);
    if (w) {
      const m = /<!-- devhub-wiki at=(\d+) by=(brain|heuristic) head=([0-9a-f]*) -->/.exec(w);
      wikiAt = m ? Number(m[1]) : mtime(wikiPath);
      wikiBy = (m?.[2] as KnowledgeStatus["wikiBy"]) ?? null;
      if (m?.[3]) {
        try {
          commitsSinceWiki = Number(git(root, ["rev-list", "--count", `${m[3]}..HEAD`]).out.trim()) || 0;
        } catch {
          commitsSinceWiki = 0;
        }
      }
    }
    return { root, name: path.basename(root), chunks: idx.chunks.length, byKind, indexedAt: idx.at, wikiAt, wikiBy, commitsSinceWiki };
  }

  search(root: string, query: string, limit = 8, kinds?: KnowledgeKind[] | null): KnowledgeHit[] {
    return search(this.index(root).chunks, query, limit, kinds);
  }

  /** A short block a new session can be given: the most relevant knowledge for its task. */
  context(root: string, task: string, maxChars = 2500): string {
    const hits = this.search(root, task, 6).filter((h) => h.kind !== "commit" && h.kind !== "worklog");
    if (!hits.length) return "";
    let out = "[프로젝트 지식: 이 작업과 관련된 기존 결정·문서. 다르게 하려면 먼저 말할 것]\n";
    for (const h of hits) {
      const line = `- (${h.ref}) ${h.title}: ${h.text.replace(/\s+/g, " ").slice(0, 300)}\n`;
      if (out.length + line.length > maxChars) break;
      out += line;
    }
    return out;
  }

  async ask(root: string, question: string): Promise<{ answer: string; hits: KnowledgeHit[]; by: "brain" | "heuristic" }> {
    const hits = this.search(root, question, 8);
    if (!hits.length) return { answer: "관련 자료를 찾지 못했습니다. 다른 낱말로 물어보거나, 지식을 다시 모아 보세요.", hits, by: "heuristic" };
    const brain = this.o.brain;
    if (brain && brain.kind !== "heuristic" && !this.o.saver?.()) {
      const ctx = hits.map((h, i) => `[${i + 1}] (${h.kind} · ${h.ref}) ${h.title}\n${h.text.slice(0, 1200)}`).join("\n\n");
      const out = await brain.complete(ASK_SYSTEM, [{ role: "user", content: `질문: ${question}\n\n자료:\n${ctx}` }]).catch(() => null);
      if (out && out.trim()) return { answer: out.trim().slice(0, 3000), hits, by: "brain" };
    }
    return { answer: hits.slice(0, 3).map((h, i) => `[${i + 1}] ${h.title} (${h.ref}): ${h.text.replace(/\s+/g, " ").slice(0, 220)}`).join("\n"), hits, by: "heuristic" };
  }

  /** Write .devhub/wiki.md from the strongest chunks of each kind. Returns the markdown. */
  async writeWiki(root: string): Promise<{ markdown: string; by: "brain" | "heuristic" }> {
    const idx = this.index(root, true);
    const name = path.basename(root);
    const pick = (k: KnowledgeKind, n: number) => idx.chunks.filter((c) => c.kind === k && c.kind !== "wiki").sort((a, b) => b.at - a.at).slice(0, n);
    const chosen = [...pick("readme", 6), ...pick("doc", 14), ...pick("decision", 10), ...pick("memory", 20), ...pick("playbook", 8), ...pick("handoff", 4), ...pick("minutes", 4), ...pick("report", 6), ...pick("skill", 4), ...pick("commit", 3)];
    let tree = "";
    try {
      tree = git(root, ["ls-files"]).out.split("\n").filter(Boolean).map((f) => f.split("/").slice(0, 2).join("/")).filter((v, i, a) => a.indexOf(v) === i).slice(0, 80).join("\n");
    } catch {
      /* no tree */
    }
    let head = "";
    try {
      head = git(root, ["rev-parse", "HEAD"]).out.trim();
    } catch {
      /* no head */
    }
    let markdown = "";
    let by: "brain" | "heuristic" = "heuristic";
    const brain = this.o.brain;
    if (brain && brain.kind !== "heuristic" && !this.o.saver?.() && chosen.length) {
      const ctx = chosen.map((c, i) => `[${i + 1}] (${c.kind} · ${c.ref}) ${c.title}\n${c.text.slice(0, 900)}`).join("\n\n");
      const out = await brain.complete(WIKI_SYSTEM, [{ role: "user", content: `프로젝트: ${name}\n\n폴더(앞 두 단계):\n${tree}\n\n자료:\n${ctx}` }]).catch(() => null);
      if (out && /##\s/.test(out)) {
        markdown = `# ${name} 안내\n\n${out.trim().replace(/^#\s.*\n+/, "")}\n`;
        by = "brain";
      }
    }
    if (!markdown) markdown = heuristicWiki(name, idx.chunks);
    const full = `<!-- devhub-wiki at=${Date.now()} by=${by} head=${head} -->\n${redactSecrets(markdown)}`;
    fs.mkdirSync(path.join(root, ".devhub"), { recursive: true });
    fs.writeFileSync(path.join(root, WIKI_FILE), full, "utf8");
    this.cache.delete(root);
    return { markdown: full, by };
  }
}
