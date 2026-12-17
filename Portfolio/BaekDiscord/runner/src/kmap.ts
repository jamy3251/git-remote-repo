import fs from "node:fs";
import path from "node:path";
import type { KnowledgeChunk } from "./protocol.js";
import { terms } from "./knowledge.js";
import { areaOf } from "./pulse.js";
import { git } from "./snapshot.js";

/**
 * 지식 지도 (docs/designs/devhub-library-agents.md 2절): documents, decisions, people, code folders and
 * concepts of one project as a graph, grouped into clusters, with the gaps (code without documents,
 * documents that may be stale). Built only from what knowledge.gather() and git already give.
 */

export type MapNodeKind = "doc" | "decision" | "person" | "folder" | "concept";
export type MapEdgeKind = "links" | "mentions" | "wrote" | "decided" | "shares";

export interface MapNode {
  id: string;
  kind: MapNodeKind;
  label: string;
  ref?: string;
  weight: number;
  at?: number;
}

export interface MapEdge {
  a: string;
  b: string;
  kind: MapEdgeKind;
  w: number;
}

export interface MapCluster {
  id: string;
  label: string;
  nodes: string[];
  expert: string | null;
  size: number;
}

export interface MapGap {
  kind: "undocumented" | "stale";
  folder?: string;
  doc?: string;
  text: string;
}

export interface KnowledgeMap {
  root: string;
  at: number;
  nodes: MapNode[];
  edges: MapEdge[];
  clusters: MapCluster[];
  gaps: MapGap[];
}

export interface MapCommit {
  author: string;
  at: number;
  files: string[];
}

export interface MapInput {
  root: string;
  chunks: KnowledgeChunk[];
  commits?: MapCommit[];
  now?: number;
}

export const MAX_NODES = 300;
export const MAX_EDGES = 1200;
const MAX_CONCEPTS = 60;
const DOC_KINDS = new Set(["readme", "doc", "wiki", "research", "handoff", "minutes", "playbook", "skill"]);

/** Words that say nothing about a topic: English fillers, markdown noise, Korean particle pieces. */
const STOP = new Set([
  ..."the and for with this that from are was were will have has not but you your can all any into about when what which then than they them their there here our out use used using also only more most such each other some how why who its it's one two new get set run add see may must should would could just like make made does did done via per etc http https www com org md ts tsx js json yml yaml html todo none null true false".split(" "),
  ..."하는 하고 하면 하지 해서 했다 합니다 있는 있다 있습 없는 없다 없습 니다 습니 입니 이다 으로 에서 에게 까지 부터 보다 처럼 그리 그래 그러 그런 이런 저런 같은 같이 때문 위해 대한 대해 통해 따라 지금 이번 다음 모든 각각 경우 정도 이상 이하 하나 우리 여기 거기 것은 것을 것이 수는 수를 수가 있을 없을 되는 된다 됩니 한다 주세 세요 십시 시오 아요 어요 에는 에도 와는 과는 이나 또는 그리고 하지만 그러나 이것 저것 무엇 어떤 사람 내용 부분 관련 사용 확인".split(" "),
]);

const isNoise = (t: string) => STOP.has(t) || /^\d+$/.test(t) || t.length < 2;

/** Endings and particles cut off a Korean word, longest first ("장바구니를" → "장바구니", "처리합니다" → "처리"). */
const ENDINGS = ["입니다", "합니다", "습니다", "됩니다", "니다", "에서는", "에서", "에게", "까지", "부터", "으로", "처럼", "보다", "하고", "하며", "해서", "하는", "하면", "한다", "했다", "은", "는", "이", "가", "을", "를", "에", "의", "도", "로", "와", "과", "만", "요"];

/**
 * Concept words: latin words as knowledge.terms() cuts them, and whole Korean words without their endings.
 * (The two-letter pieces terms() makes for search are good for finding, noisy as names on a map.)
 */
export function conceptTerms(text: string): string[] {
  const out = terms(text).filter((t) => /^[a-z0-9_]+$/.test(t) && t.length >= 3);
  for (const m of text.matchAll(/[가-힣]+/g)) {
    let w = m[0];
    for (const e of ENDINGS) {
      if (w.length - e.length >= 2 && w.endsWith(e)) {
        w = w.slice(0, -e.length);
        break;
      }
    }
    if (w.length >= 2 && w.length <= 8) out.push(w);
  }
  return out;
}

/** Commits with the files they touched (relative to the project), newest first. */
export function commitFiles(root: string, n = 400): MapCommit[] {
  const r = git(root, ["-c", "core.quotepath=false", "log", "--no-merges", "-n", String(n), "--format=%x1e%an%x1f%ct", "--name-only", "--relative", "--", "."]);
  if (!r.ok) return [];
  const out: MapCommit[] = [];
  for (const rec of r.out.split("\x1e")) {
    const [head, ...rest] = rec.split("\n");
    const [an, ct] = head.split("\x1f");
    if (!an || !ct) continue;
    out.push({ author: an.trim(), at: Number(ct) * 1000, files: rest.map((l) => l.trim()).filter((f) => f && !f.startsWith(".devhub/")) });
  }
  return out;
}

const mtime = (f: string) => {
  try {
    return fs.statSync(f).mtimeMs;
  } catch {
    return 0;
  }
};

/** Path-like tokens in text: `web/components/cart.tsx`, runner/src, ./docs/x.md. */
function pathMentions(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/(?:^|[\s`'"(\[])\.?\/?([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+)\/?/g)) {
    const p = m[1].replace(/^\.\//, "");
    if (/^https?:|:\/\//.test(p) || p.includes("..")) continue;
    out.add(p);
  }
  return [...out];
}

/** Markdown links to other local markdown files, resolved against the linking file. */
function mdLinks(text: string, fromRef: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/\]\(([^)\s#]+\.md)(?:#[^)]*)?\)/gi)) {
    if (/^[a-z]+:/i.test(m[1])) continue;
    const target = m[1].startsWith("/") ? m[1].slice(1) : path.posix.normalize(path.posix.join(path.posix.dirname(fromRef), m[1]));
    out.add(target);
  }
  return [...out];
}

export function buildMap(input: MapInput): KnowledgeMap {
  const { root } = input;
  const now = input.now ?? Date.now();
  const commits = input.commits ?? commitFiles(root);
  const nodes = new Map<string, MapNode>();
  const edges = new Map<string, MapEdge>();
  const node = (n: MapNode): MapNode => {
    const have = nodes.get(n.id);
    if (have) {
      have.weight += n.weight;
      if (n.at && (!have.at || n.at > have.at)) have.at = n.at;
      return have;
    }
    nodes.set(n.id, { ...n });
    return nodes.get(n.id)!;
  };
  const edge = (a: string, b: string, kind: MapEdgeKind, w = 1) => {
    if (a === b) return;
    const [x, y] = a < b ? [a, b] : [b, a];
    const k = `${x}|${y}|${kind}`;
    const have = edges.get(k);
    if (have) have.w += w;
    else edges.set(k, { a: x, b: y, kind, w });
  };

  // People and folders from commits.
  const folderChanges = new Map<string, number[]>();
  for (const c of commits) {
    const pid = `person:${c.author.toLowerCase()}`;
    node({ id: pid, kind: "person", label: c.author, weight: 1, at: c.at });
    for (const area of new Set(c.files.map(areaOf))) {
      if (area === "(맨 위)") continue;
      const fid = `folder:${area}`;
      node({ id: fid, kind: "folder", label: area, ref: area, weight: 1, at: c.at });
      edge(pid, fid, "wrote", 1);
      folderChanges.set(area, [...(folderChanges.get(area) ?? []), c.at]);
    }
  }
  const knownFolders = new Set([...nodes.values()].filter((n) => n.kind === "folder").map((n) => n.label));
  const folderFor = (p: string): string | null => {
    const clean = p.replace(/\/+$/, "");
    // A mention of the folder itself ("server/pay") or of a file in it.
    const two = clean.split("/").slice(0, 2).join("/");
    if (knownFolders.has(two)) return two;
    const area = areaOf(clean);
    if (area !== "(맨 위)" && knownFolders.has(area)) return area;
    const isDir = (rel: string) => {
      try {
        return fs.statSync(path.join(root, rel)).isDirectory();
      } catch {
        return false;
      }
    };
    if (clean.includes("/") && isDir(clean)) return two;
    if (area !== "(맨 위)" && isDir(area)) return area;
    return null;
  };

  // Documents and decisions, grouped by where they came from.
  const byRef = new Map<string, KnowledgeChunk[]>();
  for (const c of input.chunks) {
    if (c.kind === "commit" || c.kind === "worklog") continue;
    const key = c.kind === "memory" || c.kind === "decision" ? (c.ref === ".devhub/memory.md" ? c.id : c.ref) : c.ref;
    byRef.set(key, [...(byRef.get(key) ?? []), c]);
  }
  const docText = new Map<string, string>();
  const docAt = new Map<string, number>();
  const docTerms = new Map<string, Map<string, number>>();
  const df = new Map<string, number>();
  for (const [key, cs] of byRef) {
    const first = cs[0];
    const decision = cs.every((c) => c.kind === "decision" || c.kind === "memory");
    if (!decision && !DOC_KINDS.has(first.kind) && first.kind !== "report") continue;
    const id = `${decision ? "decision" : "doc"}:${key}`;
    const label = decision ? (first.title || first.text).slice(0, 60) : key === first.ref && key.includes("/") ? path.posix.basename(key) : key;
    const at = Math.max(...cs.map((c) => c.at || 0)) || mtime(path.join(root, first.ref));
    node({ id, kind: decision ? "decision" : "doc", label, ref: first.ref, weight: cs.length, at });
    const text = cs.map((c) => `${c.title}\n${c.text}`).join("\n");
    docText.set(id, text);
    docAt.set(id, at);
    // Concept candidates: heading words count three times.
    const tf = new Map<string, number>();
    for (const c of cs) {
      for (const t of conceptTerms(c.title)) if (!isNoise(t)) tf.set(t, (tf.get(t) ?? 0) + 3);
      for (const t of conceptTerms(c.text)) if (!isNoise(t)) tf.set(t, (tf.get(t) ?? 0) + 1);
    }
    docTerms.set(id, tf);
    for (const t of tf.keys()) df.set(t, (df.get(t) ?? 0) + 1);
  }
  const docIds = [...docTerms.keys()];

  // Links between documents, mentions of code folders, who wrote reports and decisions.
  const refToId = new Map<string, string>();
  for (const id of docIds) refToId.set(nodes.get(id)!.ref ?? "", id);
  for (const id of docIds) {
    const n = nodes.get(id)!;
    const text = docText.get(id)!;
    for (const target of mdLinks(text, n.ref ?? "")) {
      const t = refToId.get(target);
      if (t) edge(id, t, "links", 2);
    }
    for (const p of pathMentions(text)) {
      const f = folderFor(p);
      if (!f) continue;
      const fid = `folder:${f}`;
      if (!nodes.has(fid)) {
        node({ id: fid, kind: "folder", label: f, ref: f, weight: 1 });
        knownFolders.add(f);
      }
      edge(id, fid, "mentions", 1);
    }
    if (n.kind === "decision") {
      const m = /(?:^|\n)(?:제안|확인|by)[:：]?\s*([^\s·,]+)/.exec(text);
      if (m) {
        const pid = `person:${m[1].toLowerCase()}`;
        if (nodes.has(pid)) edge(pid, id, "decided", 1);
      }
    }
  }

  // Concepts: terms that appear in at least two documents but not in nearly all of them; heading-weighted.
  const nDocs = Math.max(1, docIds.length);
  const score = new Map<string, number>();
  for (const [id, tf] of docTerms) {
    void id;
    for (const [t, f] of tf) {
      const d = df.get(t) ?? 0;
      if (d < 2 || (nDocs >= 5 && d > nDocs * 0.6)) continue;
      score.set(t, (score.get(t) ?? 0) + f * Math.log(1 + nDocs / d));
    }
  }
  const concepts = [...score.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, MAX_CONCEPTS);
  for (const [t, s] of concepts) node({ id: `concept:${t}`, kind: "concept", label: t, weight: Math.round(s * 10) / 10 });
  for (const [id, tf] of docTerms) {
    const mine = concepts.filter(([t]) => (tf.get(t) ?? 0) >= 2).sort((a, b) => (tf.get(b[0]) ?? 0) - (tf.get(a[0]) ?? 0)).slice(0, 6);
    for (const [t] of mine) edge(id, `concept:${t}`, "shares", Math.min(3, tf.get(t) ?? 1));
  }

  // Caps: keep the heaviest nodes and the edges between kept nodes.
  let kept = [...nodes.values()];
  if (kept.length > MAX_NODES) {
    const deg = new Map<string, number>();
    for (const e of edges.values()) {
      deg.set(e.a, (deg.get(e.a) ?? 0) + e.w);
      deg.set(e.b, (deg.get(e.b) ?? 0) + e.w);
    }
    kept = kept.sort((a, b) => (deg.get(b.id) ?? 0) + b.weight - ((deg.get(a.id) ?? 0) + a.weight) || a.id.localeCompare(b.id)).slice(0, MAX_NODES);
  }
  const keep = new Set(kept.map((n) => n.id));
  const keptEdges = [...edges.values()]
    .filter((e) => keep.has(e.a) && keep.has(e.b))
    .sort((a, b) => b.w - a.w || (a.a + a.b).localeCompare(b.a + b.b))
    .slice(0, MAX_EDGES);
  kept.sort((a, b) => a.id.localeCompare(b.id));

  const clusters = clusterOf(kept, keptEdges);
  const gaps = gapsOf(kept, keptEdges, folderChanges, docAt, now);
  return { root, at: now, nodes: kept, edges: keptEdges, clusters, gaps };
}

/** Label propagation in a fixed order: each node takes the label its neighbours weigh most (ties: smallest id). */
function clusterOf(nodes: MapNode[], edges: MapEdge[]): MapCluster[] {
  const adj = new Map<string, Array<[string, number]>>();
  for (const n of nodes) adj.set(n.id, []);
  for (const e of edges) {
    adj.get(e.a)?.push([e.b, e.w]);
    adj.get(e.b)?.push([e.a, e.w]);
  }
  const label = new Map(nodes.map((n) => [n.id, n.id]));
  const order = nodes.map((n) => n.id).sort();
  for (let round = 0; round < 12; round++) {
    let changed = false;
    for (const id of order) {
      const tally = new Map<string, number>();
      for (const [nb, w] of adj.get(id) ?? []) tally.set(label.get(nb)!, (tally.get(label.get(nb)!) ?? 0) + w);
      if (!tally.size) continue;
      const best = [...tally.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
      if (best !== label.get(id)) {
        label.set(id, best);
        changed = true;
      }
    }
    if (!changed) break;
  }
  const groups = new Map<string, string[]>();
  for (const id of order) groups.set(label.get(id)!, [...(groups.get(label.get(id)!) ?? []), id]);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const out: MapCluster[] = [];
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const set = new Set(members);
    const concept = members.map((m) => byId.get(m)!).filter((n) => n.kind === "concept").sort((a, b) => b.weight - a.weight || a.label.localeCompare(b.label))[0];
    const folder = members.map((m) => byId.get(m)!).filter((n) => n.kind === "folder" || n.kind === "doc").sort((a, b) => b.weight - a.weight || a.label.localeCompare(b.label))[0];
    // The person with the most weight into the cluster: their own edges into its members, plus the code
    // folders they wrote that the cluster's documents talk about (a folder may sit in another cluster).
    const into = new Map<string, number>();
    const pull = new Map<string, number>();
    for (const e of edges) {
      if (e.kind !== "mentions") continue;
      const [doc, folder] = e.a.startsWith("folder:") ? [e.b, e.a] : [e.a, e.b];
      if (set.has(doc)) pull.set(folder, (pull.get(folder) ?? 0) + 1);
    }
    for (const e of edges) {
      for (const [p, o] of [[e.a, e.b], [e.b, e.a]] as const) {
        if (byId.get(p)?.kind !== "person") continue;
        const w = (set.has(o) ? e.w : 0) + (pull.get(o) ?? 0) * e.w;
        if (w) into.set(p, (into.get(p) ?? 0) + w);
      }
    }
    const expert = [...into.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    out.push({ id: "", label: (concept ?? folder ?? byId.get(members[0])!).label, nodes: members, expert: expert ? byId.get(expert[0])!.label : null, size: members.length });
  }
  out.sort((a, b) => b.size - a.size || a.label.localeCompare(b.label));
  out.forEach((c, i) => (c.id = `c${i + 1}`));
  return out;
}

function gapsOf(nodes: MapNode[], edges: MapEdge[], changes: Map<string, number[]>, docAt: Map<string, number>, now: number): MapGap[] {
  const gaps: MapGap[] = [];
  const docEdge = new Set<string>();
  const mentions = new Map<string, string[]>();
  for (const e of edges) {
    if (e.kind !== "mentions") continue;
    const [doc, folder] = e.a.startsWith("folder:") ? [e.b, e.a] : [e.a, e.b];
    docEdge.add(folder);
    mentions.set(doc, [...(mentions.get(doc) ?? []), folder]);
  }
  for (const n of nodes) {
    if (n.kind !== "folder" || docEdge.has(n.id)) continue;
    const c = changes.get(n.label)?.length ?? 0;
    if (c >= 2) gaps.push({ kind: "undocumented", folder: n.label, text: `${n.label}: 커밋 ${c}개인데 이 폴더를 말하는 문서가 없습니다` });
  }
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const [doc, folders] of mentions) {
    const at = docAt.get(doc);
    if (!at || byId.get(doc)?.kind !== "doc") continue;
    const after = folders.reduce((s, f) => s + (changes.get(f.slice(7))?.filter((t) => t > at).length ?? 0), 0);
    if (after >= 5) gaps.push({ kind: "stale", doc: byId.get(doc)!.ref ?? byId.get(doc)!.label, text: `${byId.get(doc)!.ref ?? byId.get(doc)!.label}: 이 문서가 말하는 ${folders.map((f) => f.slice(7)).join(", ")}에 문서보다 늦은 커밋 ${after}개` });
  }
  void now;
  gaps.sort((a, b) => (a.kind === b.kind ? a.text.localeCompare(b.text) : a.kind === "stale" ? -1 : 1));
  return gaps.slice(0, 30);
}

const KIND_LABEL: Record<MapNodeKind, string> = { doc: "문서", decision: "결정", person: "사람", folder: "코드", concept: "개념" };

/** Korean summary for the control chat and MCP. */
export function mapText(m: KnowledgeMap, max = 8): string {
  const byId = new Map(m.nodes.map((n) => [n.id, n]));
  const count = (k: MapNodeKind) => m.nodes.filter((n) => n.kind === k).length;
  const lines = [`지식 지도: 문서 ${count("doc")} · 결정 ${count("decision")} · 사람 ${count("person")} · 코드 폴더 ${count("folder")} · 개념 ${count("concept")}, 이음 ${m.edges.length}개, 묶음 ${m.clusters.length}개`];
  for (const c of m.clusters.slice(0, max)) {
    const docs = c.nodes.map((id) => byId.get(id)!).filter((n) => n.kind === "doc" || n.kind === "folder").slice(0, 4).map((n) => n.label);
    lines.push(`- ${c.label} (${c.size}개${c.expert ? `, 잘 아는 사람 ${c.expert}` : ""}): ${docs.join(", ")}`);
  }
  for (const g of m.gaps.slice(0, 5)) lines.push(`! ${g.kind === "stale" ? "낡을 수 있는 문서" : "문서 없는 코드"}: ${g.text}`);
  return lines.join("\n");
}
export { KIND_LABEL as MAP_KIND_LABEL };

/** Clusters on a big circle, members on a small circle around each; loose nodes on an outer ring. Deterministic. */
export function layout(m: KnowledgeMap, w = 800, h = 600): Record<string, { x: number; y: number }> {
  const pos: Record<string, { x: number; y: number }> = {};
  const cx = w / 2;
  const cy = h / 2;
  const R = Math.min(w, h) * 0.32;
  const k = Math.max(1, m.clusters.length);
  m.clusters.forEach((c, i) => {
    const a = (2 * Math.PI * i) / k - Math.PI / 2;
    const ox = k === 1 ? cx : cx + R * Math.cos(a);
    const oy = k === 1 ? cy : cy + R * Math.sin(a);
    const r = Math.min(R * 0.55, 18 + 7 * Math.sqrt(c.size));
    c.nodes.forEach((id, j) => {
      const b = (2 * Math.PI * j) / c.nodes.length;
      pos[id] = { x: Math.round(ox + r * Math.cos(b)), y: Math.round(oy + r * Math.sin(b)) };
    });
  });
  const loose = m.nodes.filter((n) => !pos[n.id]);
  loose.forEach((n, i) => {
    const a = (2 * Math.PI * i) / Math.max(1, loose.length);
    pos[n.id] = { x: Math.round(cx + Math.min(w, h) * 0.46 * Math.cos(a)), y: Math.round(cy + Math.min(w, h) * 0.46 * Math.sin(a)) };
  });
  return pos;
}
