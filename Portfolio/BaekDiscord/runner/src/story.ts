import fs from "node:fs";
import path from "node:path";
import type { ChangeReport, MeetingMinutes, StoryChapter, StoryCollab, StoryNode, StoryReport, StoryShare } from "./protocol.js";
import type { Brain } from "./supervisor/brain.js";
import { git } from "./snapshot.js";
import { readMemory } from "./memory.js";
import { redactSecrets } from "./security.js";

/**
 * 프로젝트 이야기와 기여 나무.
 *
 * From git history (with AI co-author trailers), change reports, reviews, minutes and team memory:
 * a tree of 관련 분야 → (project →) folder → file with each person's and AI's share, the chosen
 * person's part highlighted, who worked with whom, and the history told as chapters. The tree and the
 * plain chapters need no model; the written story is one model call over the same facts, citing commits.
 * Emails never leave git: only names are kept.
 */

export const MAX_COMMITS = 3000;
/** One commit touching one file counts at most this many lines (a vendored dump should not decide the story). */
const LINE_CAP = 2000;

/** First match wins. Paths are lower-case with forward slashes. */
export const FIELD_RULES: Array<{ field: string; re: RegExp }> = [
  { field: "시험·품질", re: /(^|\/)(test|tests|__tests__|e2e|spec)(\/|$)|\.(test|spec)\.[a-z]+$/ },
  { field: "문서·기획", re: /\.(md|mdx|txt|docx?|pdf)$|(^|\/)docs?\// },
  { field: "배포·운영", re: /(^|\/)(\.github|scripts?|deploy|ops|infra|docker)(\/|$)|dockerfile|\.ya?ml$|(^|\/)vercel\.json$/ },
  { field: "AI·에이전트", re: /(brain|agent|llm|prompt|mcp|supervisor|knowledge|crew|debate|minutes|research|model|embed|rag|pm(manager)?\.)/ },
  { field: "보안·인증", re: /(security|auth|token|secret|crypt|permission|allowlist|danger|guard)/ },
  { field: "협업·검토", re: /(report|review|governance|inbox|handoff|memory|teamwork|skill|playbook|story|catchup|board)/ },
  { field: "실시간·통신", re: /(socket|ws|tunnel|notify|sse|proxy|hook|webhook|messenger|kakao|telegram|discord)/ },
  { field: "모바일", re: /(^|\/)(android|ios|mobile)(\/|$)|\.(kt|kts|swift|dart)$/ },
  { field: "3D·그래픽", re: /(three|office3d|webgl|shader|\.glsl$|\.gltf$|\.glb$|canvas|sprite)/ },
  { field: "데이터·저장", re: /(store|db|sqlite|migration|schema|ledger|cache|\.sql$)/ },
  { field: "화면·프런트엔드", re: /\.(tsx|jsx|vue|svelte|css|scss|html)$|(^|\/)(components|app|pages|public|styles)(\/|$)/ },
  { field: "서버·백엔드", re: /\.(ts|js|mjs|cjs|py|go|rs|java|cs|rb|php)$/ },
];

/** Moves, renames and chores are not what a chapter is about. */
export const CHORE = /^(chore|style|wip|merge)\b|^bump|^update (lock|deps)|폴더 이동|이름 바꾸기|\brename\b|\bmove\b/i;

const IGNORE = /(^|\/)(\.devhub|node_modules|dist|build|out|\.next|coverage)(\/|$)|(package-lock\.json|\.lock|\.min\.js|\.map)$/;

export function fieldOf(file: string): string {
  const p = file.toLowerCase().replace(/\\/g, "/");
  for (const r of FIELD_RULES) if (r.re.test(p)) return r.field;
  return "기타";
}

export function moduleOf(file: string): string {
  const parts = file.split("/");
  if (parts.length <= 1) return "(최상위)";
  return parts.slice(0, Math.min(2, parts.length - 1)).join("/");
}

/** "Claude Opus 5.5 <noreply@anthropic.com>" → "AI · Claude"; a person keeps their name, never the email. */
export function contributorOf(raw: string): { who: string; kind: "person" | "ai" } {
  const name = raw.replace(/<[^>]*>/g, "").trim();
  const low = raw.toLowerCase();
  if (/claude|anthropic/.test(low)) return { who: "AI · Claude", kind: "ai" };
  if (/codex|openai|gpt/.test(low)) return { who: "AI · Codex", kind: "ai" };
  if (/gemini|google-labs|jules/.test(low)) return { who: "AI · Gemini", kind: "ai" };
  if (/copilot/.test(low)) return { who: "AI · Copilot", kind: "ai" };
  if (/^ai\b|\[bot\]|\bbot$|devhub/.test(low)) return { who: name.startsWith("AI") ? name : `AI · ${name}`, kind: "ai" };
  return { who: name || "알 수 없음", kind: "person" };
}

export interface Commit {
  sha: string;
  at: number;
  author: string;
  authorKind: "person" | "ai";
  subject: string;
  coAuthors: Array<{ who: string; kind: "person" | "ai" }>;
  files: Array<{ path: string; added: number; removed: number }>;
  root: string;
}

/** git log --numstat with co-author trailers, parsed. */
export function readCommits(root: string, max = MAX_COMMITS): Commit[] {
  // --relative: only this folder, paths relative to it (a project inside a bigger repository is its own story).
  const r = git(root, ["-c", "core.quotepath=false", "log", "--no-merges", "-n", String(max), "--numstat", "--relative", "--format=%x1e%H%x1f%ct%x1f%an%x1f%s%x1f%(trailers:key=Co-authored-by,valueonly,separator=%x1d)%x1f", "--", "."]);
  if (!r.ok) return [];
  return parseCommits(r.out, root);
}

export function parseCommits(out: string, root: string): Commit[] {
  const list: Commit[] = [];
  for (const rec of out.split("\x1e")) {
    const parts = rec.split("\x1f");
    if (parts.length < 6 || !parts[0]) continue;
    const [sha, ct, an, subject, co, rest] = parts;
    const a = contributorOf(an);
    const coAuthors = co
      .split("\x1d")
      .map((x) => x.trim())
      .filter(Boolean)
      .map(contributorOf)
      .filter((c, i, all) => c.who !== a.who && all.findIndex((x) => x.who === c.who) === i);
    const files: Commit["files"] = [];
    for (const line of rest.split("\n")) {
      const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line.trim());
      if (!m) continue;
      // Renames: "dir/{old => new}/f" and "old => new".
      const p = m[3].replace(/\{[^}]* => ([^}]*)\}/g, "$1").replace(/^.* => /, "").replace(/\/\//g, "/");
      if (IGNORE.test(p)) continue;
      files.push({ path: p, added: m[1] === "-" ? 0 : Math.min(LINE_CAP, Number(m[1])), removed: m[2] === "-" ? 0 : Math.min(LINE_CAP, Number(m[2])) });
    }
    list.push({ sha, at: Number(ct) * 1000, author: a.who, authorKind: a.kind, subject: redactSecrets(subject).slice(0, 200), coAuthors, files, root });
  }
  return list;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

interface Acc {
  node: StoryNode;
  commits: Set<string>;
  shares: Map<string, StoryShare & { set: Set<string> }>;
  mineSet: Set<string>;
  cand: Array<{ sha: string; subject: string; who: string; at: number; lines: number; mine: boolean }>;
  kids: Map<string, Acc>;
}

function acc(id: string, kind: StoryNode["kind"], label: string): Acc {
  return {
    node: { id, kind, label, commits: 0, lines: 0, mine: { commits: 0, lines: 0, withAi: 0 }, shares: [], first: null, last: null, highlights: [], children: [] },
    commits: new Set(),
    shares: new Map(),
    mineSet: new Set(),
    cand: [],
    kids: new Map(),
  };
}

function child(a: Acc, key: string, kind: StoryNode["kind"], label: string): Acc {
  let k = a.kids.get(key);
  if (!k) {
    k = acc(`${a.node.id}/${key}`, kind, label);
    a.kids.set(key, k);
  }
  return k;
}

function add(a: Acc, c: Commit, ad: number, rm: number, isMine: boolean): void {
  const lines = ad + rm;
  a.commits.add(c.sha);
  a.node.lines += lines;
  a.node.first = a.node.first === null ? c.at : Math.min(a.node.first, c.at);
  a.node.last = a.node.last === null ? c.at : Math.max(a.node.last, c.at);
  const withAi = c.coAuthors.some((x) => x.kind === "ai");
  for (const p of [{ who: c.author, kind: c.authorKind }, ...c.coAuthors]) {
    const s = a.shares.get(p.who) ?? { who: p.who, kind: p.kind, commits: 0, added: 0, removed: 0, withAi: 0, set: new Set<string>() };
    if (!s.set.has(c.sha)) {
      s.set.add(c.sha);
      s.commits++;
      if (p.who === c.author && withAi) s.withAi++;
    }
    s.added += ad;
    s.removed += rm;
    a.shares.set(p.who, s);
  }
  if (isMine) {
    if (!a.mineSet.has(c.sha)) {
      a.mineSet.add(c.sha);
      if (withAi) a.node.mine.withAi++;
    }
    a.node.mine.lines += lines;
  }
  const prev = a.cand.find((x) => x.sha === c.sha);
  if (prev) prev.lines += lines;
  else a.cand.push({ sha: c.sha.slice(0, 7), subject: c.subject, who: c.author, at: c.at, lines, mine: isMine });
}

function finish(a: Acc, sortMine: boolean, maxKids: number): StoryNode {
  const n = a.node;
  n.commits = a.commits.size;
  n.mine.commits = a.mineSet.size;
  n.shares = [...a.shares.values()].map(({ set: _s, ...s }) => s).sort((x, y) => y.commits - x.commits).slice(0, 8);
  // Highlights: the person's biggest first, skipping chores.
  n.highlights = a.cand
    .filter((x) => !CHORE.test(x.subject))
    .sort((x, y) => Number(y.mine) - Number(x.mine) || y.lines - x.lines)
    .slice(0, 3)
    .map(({ sha, subject, who, at }) => ({ sha, subject, who, at }));
  const kids = [...a.kids.values()].map((k) => finish(k, sortMine, maxKids)).filter((k) => k.lines > 0);
  kids.sort((x, y) => (sortMine ? y.mine.lines - x.mine.lines : 0) || y.lines - x.lines);
  n.children = kids.slice(0, maxKids);
  const rest = kids.slice(maxKids);
  if (rest.length) {
    n.children.push({
      id: `${n.id}/__rest`,
      kind: rest[0].kind,
      label: `그 밖에 ${rest.length}개`,
      commits: rest.reduce((s, k) => s + k.commits, 0),
      lines: rest.reduce((s, k) => s + k.lines, 0),
      mine: { commits: rest.reduce((s, k) => s + k.mine.commits, 0), lines: rest.reduce((s, k) => s + k.mine.lines, 0), withAi: rest.reduce((s, k) => s + k.mine.withAi, 0) },
      shares: [],
      first: Math.min(...rest.map((k) => k.first ?? Infinity)),
      last: Math.max(...rest.map((k) => k.last ?? 0)),
      highlights: [],
      children: [],
    });
  }
  return n;
}

export interface StoryInput {
  roots: string[];
  person: string;
  aliases: string[];
  commits: Commit[];
  reports: ChangeReport[];
  minutes: MeetingMinutes[];
  memory: Array<{ proposedBy: string; confirmedBy: string | null; kind: string; state: string }>;
  now?: number;
}

export function isMine(who: string, aliases: string[]): boolean {
  return aliases.some((a) => same(a, who));
}

export function buildTree(input: StoryInput): StoryNode {
  const all = input.roots.length > 1;
  const top = acc("root", "root", all ? input.person : path.basename(input.roots[0] ?? "프로젝트"));
  for (const c of input.commits) {
    const mine = isMine(c.author, input.aliases);
    const project = path.basename(c.root);
    // A commit counts once per node, with the lines it changed there.
    const perNode = new Map<Acc, [number, number]>();
    const bump = (a: Acc, f: { added: number; removed: number }) => {
      const v = perNode.get(a) ?? [0, 0];
      perNode.set(a, [v[0] + f.added, v[1] + f.removed]);
    };
    for (const f of c.files) {
      const l = f;
      const field = child(top, fieldOf(f.path), "field", fieldOf(f.path));
      bump(top, l);
      bump(field, l);
      if (all) {
        const proj = child(field, project, "project", project);
        bump(proj, l);
        bump(child(proj, moduleOf(f.path), "module", moduleOf(f.path)), l);
      } else {
        const mod = child(field, moduleOf(f.path), "module", moduleOf(f.path));
        bump(mod, l);
        // The path inside the folder, so two files of the same name stay apart.
        const m = moduleOf(f.path);
        bump(child(mod, f.path, "file", m === "(최상위)" ? f.path : f.path.slice(m.length + 1)), l);
      }
    }
    for (const [a, [ad, rm]] of perNode) add(a, c, ad, rm, mine);
  }
  return finish(top, all, all ? 8 : 10);
}

export function collabsOf(input: StoryInput): StoryCollab[] {
  const m = new Map<string, StoryCollab>();
  const bump = (a: string, b: string, how: StoryCollab["how"], n = 1) => {
    if (same(a, b)) return;
    const [x, y] = how === "reviewed" || how === "handoff" ? [a, b] : [a, b].sort();
    const k = `${how}|${x}|${y}`;
    const e = m.get(k) ?? { a: x, b: y, how, count: 0 };
    e.count += n;
    m.set(k, e);
  };
  const modules = new Map<string, Set<string>>();
  for (const c of input.commits) {
    for (const co of c.coAuthors) bump(c.author, co.who, "coauthored");
    for (const f of c.files) {
      const key = `${path.basename(c.root)}:${moduleOf(f.path)}`;
      const s = modules.get(key) ?? new Set<string>();
      s.add(c.author);
      modules.set(key, s);
    }
  }
  for (const people of modules.values()) {
    const ps = [...people].filter((p) => !p.startsWith("AI"));
    for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) bump(ps[i], ps[j], "same-module");
  }
  for (const r of input.reports) for (const v of r.reviews) bump(r.author, v.by, "reviewed");
  return [...m.values()].sort((a, b) => b.count - a.count).slice(0, 30);
}

/** History in chapters: months grouped while the main field stays the same, at most 8. */
export function chaptersOf(input: StoryInput): StoryChapter[] {
  const cs = [...input.commits].sort((a, b) => a.at - b.at);
  if (!cs.length) return [];
  type Bin = { from: number; to: number; commits: Commit[]; field: Map<string, number> };
  const bins: Bin[] = [];
  // Short, dense histories by week; long ones by month.
  const weekly = cs[cs.length - 1].at - cs[0].at < 120 * 86_400_000;
  const binOf = (t: number) => (weekly ? Math.floor((t + 3 * 86_400_000) / (7 * 86_400_000)) : new Date(t).getFullYear() * 12 + new Date(t).getMonth());
  for (const c of cs) {
    const key = binOf(c.at);
    let b = bins[bins.length - 1];
    const bKey = b ? binOf(b.from) : -1;
    if (!b || key !== bKey) {
      b = { from: c.at, to: c.at, commits: [], field: new Map() };
      bins.push(b);
    }
    b.to = c.at;
    b.commits.push(c);
    for (const f of c.files) b.field.set(fieldOf(f.path), (b.field.get(fieldOf(f.path)) ?? 0) + f.added + f.removed);
  }
  const lead = (b: Bin) => [...b.field.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] ?? "기타";
  // Merge neighbours with the same lead field, then the smallest neighbours, until 8 remain.
  let merged: Bin[] = [];
  for (const b of bins) {
    const last = merged[merged.length - 1];
    const cap = Math.max(8, Math.ceil(cs.length / 4));
    if (last && lead(last) === lead(b) && last.commits.length + b.commits.length <= cap) {
      last.to = b.to;
      last.commits.push(...b.commits);
      for (const [k, v] of b.field) last.field.set(k, (last.field.get(k) ?? 0) + v);
    } else merged.push({ ...b, field: new Map(b.field), commits: [...b.commits] });
  }
  while (merged.length > 8) {
    let at = 0;
    let best = Infinity;
    for (let i = 0; i < merged.length - 1; i++) {
      const n = merged[i].commits.length + merged[i + 1].commits.length;
      if (n < best) {
        best = n;
        at = i;
      }
    }
    const [a, b] = [merged[at], merged[at + 1]];
    a.to = b.to;
    a.commits.push(...b.commits);
    for (const [k, v] of b.field) a.field.set(k, (a.field.get(k) ?? 0) + v);
    merged = [...merged.slice(0, at + 1), ...merged.slice(at + 2)];
  }
  const ym = (t: number) => {
    const d = new Date(t);
    return weekly ? `${d.getMonth() + 1}.${d.getDate()}` : `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, "0")}`;
  };
  return merged.map((b) => {
    const fields = [...b.field.entries()].sort((x, y) => y[1] - x[1]).slice(0, 3).map(([k]) => k);
    const lines = (c: Commit) => c.files.reduce((n, f) => n + f.added + f.removed, 0);
    const key = [...b.commits].filter((c) => !CHORE.test(c.subject)).sort((x, y) => lines(y) - lines(x)).slice(0, 4);
    const people = [...new Set(b.commits.flatMap((c) => [c.author, ...c.coAuthors.map((x) => x.who)]))];
    const mine = b.commits.filter((c) => isMine(c.author, input.aliases));
    const withAi = mine.filter((c) => c.coAuthors.some((x) => x.kind === "ai")).length;
    const decisions = input.minutes.filter((m) => m.at >= b.from && m.at <= b.to + 86_400_000).flatMap((m) => m.decisions).slice(0, 3);
    const projects = [...new Set(b.commits.map((c) => path.basename(c.root)))];
    const text = [
      `${fields.join("·")} 중심의 시기. ${projects.length > 1 ? `${projects.slice(0, 4).join(", ")}에서 ` : ""}커밋 ${b.commits.length}개, 참여 ${people.filter((x) => !x.startsWith("AI")).length}명${people.some((x) => x.startsWith("AI")) ? `, AI ${people.filter((x) => x.startsWith("AI")).map((x) => x.replace(/^AI · /, "")).join(", ")}` : ""}.`,
      key.length ? `큰 변화: ${key.map((c) => `${c.subject} (${c.sha.slice(0, 7)})`).join("; ")}.` : "",
      mine.length ? `${input.person}의 몫은 커밋 ${mine.length}개${withAi ? `, 그중 ${withAi}개는 AI와 함께` : ""}.` : `${input.person}의 커밋은 없다.`,
      decisions.length ? `이때 정한 것: ${decisions.join("; ")}.` : "",
    ]
      .filter(Boolean)
      .join(" ");
    return { title: `${ym(b.from)}~${ym(b.to)} ${fields[0] ?? ""}`.trim(), from: b.from, to: b.to, fields, text, refs: key.map((c) => c.sha.slice(0, 7)), people: people.slice(0, 8) };
  });
}

export function summaryOf(input: StoryInput, tree: StoryNode): StoryReport["summary"] {
  const mine = input.commits.filter((c) => isMine(c.author, input.aliases));
  const total = tree.mine.lines || 1;
  return {
    commits: input.commits.length,
    mineCommits: mine.length,
    mineLines: tree.mine.lines,
    withAi: mine.filter((c) => c.coAuthors.some((x) => x.kind === "ai")).length,
    reportsWritten: input.reports.filter((r) => isMine(r.author, input.aliases) || (r.owner ? isMine(r.owner, input.aliases) : false)).length,
    reviewsGiven: input.reports.reduce((n, r) => n + r.reviews.filter((v) => isMine(v.by, input.aliases)).length, 0),
    decisions: input.memory.filter((m) => m.kind === "decision" && m.state === "confirmed" && (isMine(m.proposedBy, input.aliases) || (m.confirmedBy ? isMine(m.confirmedBy, input.aliases) : false))).length,
    first: mine.length ? Math.min(...mine.map((c) => c.at)) : null,
    last: mine.length ? Math.max(...mine.map((c) => c.at)) : null,
    topFields: tree.children
      .filter((f) => f.mine.lines > 0)
      .map((f) => ({ field: f.label, share: Math.round((f.mine.lines / total) * 1000) / 10, lines: f.mine.lines }))
      .sort((a, b) => b.lines - a.lines)
      .slice(0, 6),
  };
}

export function peopleOf(commits: Commit[]): StoryReport["people"] {
  const m = new Map<string, { who: string; kind: "person" | "ai"; commits: number; lines: number }>();
  for (const c of commits) {
    const l = c.files.reduce((n, f) => n + f.added + f.removed, 0);
    for (const p of [{ who: c.author, kind: c.authorKind }, ...c.coAuthors]) {
      const e = m.get(p.who) ?? { who: p.who, kind: p.kind, commits: 0, lines: 0 };
      e.commits++;
      e.lines += l;
      m.set(p.who, e);
    }
  }
  return [...m.values()].sort((a, b) => b.commits - a.commits);
}

export const STORY_SYSTEM = `너는 한 개발자(또는 팀)의 작업 이력을 이야기로 정리하는 기록가다. 주어진 사실(JSON)만 쓴다. 없는 사건·수치·감정을 지어내지 않는다.
각 장(chapter)을 3~5문장 한국어 산문으로 쓴다: 무엇을 왜 시작했고, 누구와(사람·AI) 어떻게 나눠 했고, 무엇이 바뀌었는지. 문장 끝에 근거 커밋을 (abc1234)처럼 붙인다.
대상 인물의 기여는 구체적으로(분야·파일·결정), 다른 사람과 AI의 몫도 공정하게 적는다. 과장·홍보 문구·이모지 금지.
JSON 하나로만 답한다: {"opening":"전체를 두세 문장으로","chapters":[{"title":"짧은 장 제목","text":"본문","refs":["abc1234"]}],"closing":"지금 어디에 와 있고 다음은 무엇인지 한두 문장"}`;

export async function writeStory(brain: Brain | null, report: StoryReport, commits: Commit[]): Promise<{ opening: string; chapters: StoryChapter[]; closing: string; by: "brain" | "heuristic" }> {
  const plain = { opening: `${report.person}: 커밋 ${report.summary.mineCommits}개(전체 ${report.summary.commits}개 중), 주요 분야 ${report.summary.topFields.map((f) => `${f.field} ${f.share}%`).join(", ") || "없음"}.`, chapters: report.chapters, closing: "", by: "heuristic" as const };
  if (!brain || brain.kind === "heuristic" || !report.chapters.length) return plain;
  const facts = {
    person: report.person,
    scope: report.scope,
    projects: report.roots.map((r) => path.basename(r)),
    summary: report.summary,
    collaborators: report.collabs.slice(0, 12),
    chapters: report.chapters.map((ch) => ({
      title: ch.title,
      period: [new Date(ch.from).toISOString().slice(0, 10), new Date(ch.to).toISOString().slice(0, 10)],
      fields: ch.fields,
      people: ch.people,
      commits: commits
        .filter((c) => c.at >= ch.from && c.at <= ch.to)
        .sort((a, b) => b.files.reduce((n, f) => n + f.added + f.removed, 0) - a.files.reduce((n, f) => n + f.added + f.removed, 0))
        .slice(0, 14)
        .map((c) => ({ sha: c.sha.slice(0, 7), who: c.author, with: c.coAuthors.map((x) => x.who), subject: c.subject, project: path.basename(c.root), files: c.files.slice(0, 4).map((f) => f.path) })),
      plain: ch.text,
    })),
  };
  const out = await brain.complete(STORY_SYSTEM, [{ role: "user", content: JSON.stringify(facts).slice(0, 60_000) }]).catch(() => null);
  if (!out) return plain;
  try {
    const j = JSON.parse(out.slice(out.indexOf("{"), out.lastIndexOf("}") + 1)) as { opening?: string; closing?: string; chapters?: Array<{ title?: string; text?: string; refs?: string[] }> };
    if (!Array.isArray(j.chapters) || !j.chapters.length) return plain;
    const known = new Set(commits.map((c) => c.sha.slice(0, 7)));
    const chapters = report.chapters.map((ch, i) => {
      const w = j.chapters![i];
      if (!w?.text) return ch;
      // A cited commit that is not in the history is dropped from refs and its mark removed from the text.
      const text = redactSecrets(w.text).replace(/\(([0-9a-f]{7})\)/g, (m, sha: string) => (known.has(sha) ? m : ""));
      return { ...ch, title: (w.title || ch.title).slice(0, 80), text: text.slice(0, 2000), refs: (w.refs ?? []).filter((r) => known.has(r)).slice(0, 10) };
    });
    return { opening: redactSecrets(j.opening ?? "").slice(0, 600), chapters, closing: redactSecrets(j.closing ?? "").slice(0, 400), by: "brain" };
  } catch {
    return plain;
  }
}

export function storyMarkdown(r: StoryReport, written: { opening: string; chapters: StoryChapter[]; closing: string }): string {
  const d = (t: number | null) => (t ? new Date(t).toISOString().slice(0, 10) : "-");
  const lines = [
    `# ${r.person}의 이야기${r.scope === "project" ? `: ${path.basename(r.roots[0] ?? "")}` : ""}`,
    "",
    `<!-- devhub-story at=${r.builtAt} by=${r.storyBy} -->`,
    "",
    written.opening,
    "",
    `- 기간: ${d(r.summary.first)} ~ ${d(r.summary.last)}`,
    `- 커밋: ${r.summary.mineCommits}개 / 전체 ${r.summary.commits}개 (AI와 함께 ${r.summary.withAi}개), 바꾼 줄 ${r.summary.mineLines.toLocaleString("en-US")}`,
    `- 변경 보고서 ${r.summary.reportsWritten}건 작성, 검토 ${r.summary.reviewsGiven}건, 확정한 결정 ${r.summary.decisions}건`,
    `- 분야: ${r.summary.topFields.map((f) => `${f.field} ${f.share}%`).join(", ")}`,
    "",
    "## 기여 나무",
    "",
    ...treeLines(r.tree, 0),
    "",
    "## 이야기",
    "",
  ];
  for (const ch of written.chapters) lines.push(`### ${ch.title}`, "", ch.text, "");
  if (written.closing) lines.push("## 지금", "", written.closing, "");
  if (r.collabs.length) {
    const how = { reviewed: "검토", coauthored: "함께 커밋", handoff: "이어받음", "same-module": "같은 폴더" } as const;
    lines.push("## 함께한 사람과 AI", "", ...r.collabs.slice(0, 12).map((c) => `- ${c.a} · ${c.b}: ${how[c.how]} ${c.count}`), "");
  }
  return lines.join("\n");
}

function treeLines(n: StoryNode, depth: number): string[] {
  if (depth > 3) return [];
  const pct = n.lines ? Math.round((n.mine.lines / n.lines) * 100) : 0;
  const me = depth === 0 ? "" : ` — 내 몫 ${pct}% (커밋 ${n.mine.commits}${n.mine.withAi ? `, AI와 ${n.mine.withAi}` : ""})`;
  const out = depth === 0 ? [] : [`${"  ".repeat(depth - 1)}- ${n.label}: ${n.lines.toLocaleString("en-US")}줄${me}`];
  for (const c of n.children.slice(0, depth === 0 ? 12 : 6)) out.push(...treeLines(c, depth + 1));
  return out;
}

/** Reads what a root keeps beside git: change reports, minutes, team memory. */
export function sideRecords(root: string): { reports: ChangeReport[]; minutes: MeetingMinutes[]; memory: StoryInput["memory"] } {
  const reports: ChangeReport[] = [];
  const minutes: MeetingMinutes[] = [];
  const dir = path.join(root, ".devhub");
  try {
    for (const id of fs.readdirSync(path.join(dir, "reports"))) {
      try {
        reports.push(JSON.parse(fs.readFileSync(path.join(dir, "reports", id, "report.json"), "utf8")) as ChangeReport);
      } catch {
        /* not a report */
      }
    }
  } catch {
    /* none */
  }
  try {
    for (const f of fs.readdirSync(path.join(dir, "minutes"))) {
      if (!f.endsWith(".json")) continue;
      try {
        minutes.push(JSON.parse(fs.readFileSync(path.join(dir, "minutes", f), "utf8")) as MeetingMinutes);
      } catch {
        /* broken */
      }
    }
  } catch {
    /* none */
  }
  let memory: StoryInput["memory"] = [];
  try {
    memory = readMemory(root);
  } catch {
    memory = [];
  }
  return { reports, minutes, memory };
}

export class StoryStore {
  private cache = new Map<string, { report: StoryReport; commits: Commit[] }>();

  constructor(private o: { brain: Brain | null; authorOf: (root: string) => string; saver?: () => boolean }) {}

  build(roots: string[], opts: { person?: string | null; aliases?: string[] } = {}): { report: StoryReport; commits: Commit[] } {
    const uniq = [...new Set(roots)].slice(0, 30);
    const person = (opts.person?.trim() || this.o.authorOf(uniq[0] ?? process.cwd())).slice(0, 60);
    const aliases = [...new Set([person, ...(opts.aliases ?? []), ...(opts.person ? [] : uniq.map((r) => this.o.authorOf(r)))].map((a) => a.trim()).filter(Boolean))].slice(0, 12);
    const heads = uniq.map((r) => git(r, ["rev-parse", "HEAD"]).out.trim()).join(",");
    const key = `${uniq.join("|")}#${aliases.join(",")}#${heads}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    const commits = uniq.flatMap((r) => readCommits(r));
    const side = uniq.map(sideRecords);
    const input: StoryInput = { roots: uniq, person, aliases, commits, reports: side.flatMap((s) => s.reports), minutes: side.flatMap((s) => s.minutes), memory: side.flatMap((s) => s.memory) };
    const tree = buildTree(input);
    const report: StoryReport = {
      scope: uniq.length > 1 ? "all" : "project",
      roots: uniq,
      person,
      aliases,
      people: peopleOf(commits).slice(0, 30),
      tree,
      chapters: chaptersOf(input),
      collabs: collabsOf(input),
      summary: summaryOf(input, tree),
      storyBy: "heuristic",
      builtAt: Date.now(),
    };
    const v = { report, commits };
    this.cache.set(key, v);
    if (this.cache.size > 20) this.cache.delete(this.cache.keys().next().value!);
    return v;
  }

  /** Writes the story (one model call unless saving tokens) and saves it as markdown. */
  async write(roots: string[], opts: { person?: string | null; aliases?: string[]; saveTo?: string | null } = {}): Promise<{ report: StoryReport; markdown: string; opening: string; closing: string; file: string | null }> {
    const { report, commits } = this.build(roots, opts);
    const written = await writeStory(this.o.saver?.() ? null : this.o.brain, report, commits);
    const out: StoryReport = { ...report, chapters: written.chapters, storyBy: written.by };
    const markdown = storyMarkdown(out, written);
    let file: string | null = null;
    if (opts.saveTo) {
      try {
        fs.mkdirSync(path.dirname(opts.saveTo), { recursive: true });
        fs.writeFileSync(opts.saveTo, markdown, "utf8");
        file = opts.saveTo;
      } catch {
        file = null;
      }
    }
    return { report: out, markdown, opening: written.opening, closing: written.closing, file };
  }
}
