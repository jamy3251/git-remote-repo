import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { KnowledgeHit, ResearchAnswer, ResearchClaim, ResearchKind, ResearchQuestion, ResearchRun, ResearchSource } from "./protocol.js";
import type { Brain } from "./supervisor/brain.js";
import { feed } from "./feed.js";
import { terms } from "./knowledge.js";
import { redactSecrets } from "./security.js";

/**
 * 목적 맞춤 조사: write what the project is for, get a sourced brief.
 *
 * 1. Plan: the purpose becomes 4-7 questions of different kinds (what we already have, similar
 *    services, technology choices, research, risks, what users say), each with Korean and English
 *    queries, using what the project already knows (wiki, decisions, fields of work).
 * 2. Gather: each kind goes to the sources that answer it (OpenAlex and arXiv for research, GitHub and
 *    npm for technology, Hacker News for what developers say, Wikipedia for concepts, the project's own
 *    knowledge and the person's other projects, and on "깊게" the AI's web search). Failures are kept.
 * 3. Rank and dedupe; 4. write answers that cite only the gathered sources; 5. check every claim: a
 *    citation that does not exist or shares no words with the claim is marked weak, a claim without one
 *    is marked unsupported. A re-run marks the sources that are new since last time.
 *
 * Only the queries leave the PC (secrets, emails and paths stripped). Without a model it still plans
 * from templates, gathers and lists sources per question.
 */

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
type Raw = Omit<ResearchSource, "n" | "score" | "questions">;

const UA = { "user-agent": "DevHub-research/1.0", accept: "application/json" };
const TIMEOUT = 9000;

export function cleanQuery(q: string): string {
  return redactSecrets(q)
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "")
    .replace(/[A-Za-z]:\\[^\s]+|\/(Users|home)\/[^\s]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

async function getJson(f: Fetch, url: string, retry = true): Promise<unknown> {
  try {
    return await getJsonOnce(f, url);
  } catch (e) {
    // Free APIs limit bursts (OpenAlex, GitHub): one polite retry.
    if (!retry || (e as Error).message !== "429") throw e;
    await new Promise((r) => setTimeout(r, 1200));
    return getJsonOnce(f, url);
  }
}

async function getJsonOnce(f: Fetch, url: string): Promise<unknown> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), TIMEOUT);
  try {
    const r = await f(url, { headers: UA, signal: ac.signal });
    if (!r.ok) throw new Error(`${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

async function getText(f: Fetch, url: string): Promise<string> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), TIMEOUT);
  try {
    const r = await f(url, { headers: { "user-agent": UA["user-agent"] }, signal: ac.signal });
    if (!r.ok) throw new Error(`${r.status}`);
    return await r.text();
  } finally {
    clearTimeout(t);
  }
}

const strip = (s: string) => s.replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d: string) => String.fromCharCode(Number(d))).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();

/** OpenAlex abstracts come as an inverted index. */
export function abstractOf(inv: Record<string, number[]> | null | undefined): string {
  if (!inv) return "";
  const words: string[] = [];
  for (const [w, at] of Object.entries(inv)) for (const i of at) words[i] = w;
  return words.filter(Boolean).join(" ");
}

export const SOURCES: Record<string, (f: Fetch, q: string) => Promise<Raw[]>> = {
  async openalex(f, q) {
    const j = (await getJson(f, `https://api.openalex.org/works?search=${encodeURIComponent(q)}&per-page=6&select=id,doi,title,publication_year,cited_by_count,abstract_inverted_index`)) as { results?: Array<{ id: string; doi?: string | null; title?: string; publication_year?: number; cited_by_count?: number; abstract_inverted_index?: Record<string, number[]> }> };
    return (j.results ?? []).filter((w) => w.title).map((w) => ({ url: w.doi || w.id, title: w.title!, origin: "openalex", snippet: abstractOf(w.abstract_inverted_index).slice(0, 600), at: w.publication_year ? Date.UTC(w.publication_year, 0, 1) : null, weight: w.cited_by_count ?? null }));
  },
  async arxiv(f, q) {
    const xml = await getText(f, `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(q)}&max_results=5&sortBy=relevance`);
    const out: Raw[] = [];
    for (const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
      const e = m[1];
      const pick = (tag: string) => strip(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`).exec(e)?.[1] ?? "");
      const url = pick("id");
      if (!url) continue;
      const pub = Date.parse(pick("published"));
      out.push({ url, title: pick("title"), origin: "arxiv", snippet: pick("summary").slice(0, 600), at: Number.isFinite(pub) ? pub : null, weight: null });
    }
    return out;
  },
  async github(f, q) {
    const j = (await getJson(f, `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=6`)) as { items?: Array<{ html_url: string; full_name: string; description?: string | null; stargazers_count?: number; pushed_at?: string; topics?: string[] }> };
    return (j.items ?? []).map((r) => ({ url: r.html_url, title: r.full_name, origin: "github", snippet: `${r.description ?? ""}${r.topics?.length ? ` [${r.topics.slice(0, 6).join(", ")}]` : ""}`.slice(0, 400), at: r.pushed_at ? Date.parse(r.pushed_at) : null, weight: r.stargazers_count ?? null }));
  },
  async hn(f, q) {
    const j = (await getJson(f, `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(q)}&tags=(story,comment)&hitsPerPage=8`)) as { hits?: Array<{ objectID: string; title?: string | null; story_title?: string | null; url?: string | null; comment_text?: string | null; story_text?: string | null; points?: number | null; created_at_i?: number }> };
    return (j.hits ?? []).map((h) => ({
      url: `https://news.ycombinator.com/item?id=${h.objectID}`,
      title: h.title || (h.story_title ? `댓글: ${h.story_title}` : "Hacker News"),
      origin: "hn",
      snippet: strip(h.comment_text || h.story_text || h.url || "").slice(0, 500),
      at: h.created_at_i ? h.created_at_i * 1000 : null,
      weight: h.points ?? null,
    }));
  },
  async wikipedia(f, q) {
    const lang = /[가-힣]/.test(q) ? "ko" : "en";
    const j = (await getJson(f, `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&format=json&srlimit=4&origin=*`)) as { query?: { search?: Array<{ title: string; snippet: string; timestamp?: string }> } };
    return (j.query?.search ?? []).map((s) => ({ url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(s.title.replace(/ /g, "_"))}`, title: s.title, origin: "wikipedia", snippet: strip(s.snippet), at: s.timestamp ? Date.parse(s.timestamp) : null, weight: null }));
  },
  async npm(f, q) {
    const j = (await getJson(f, `https://registry.npmjs.org/-/v1/search?text=${encodeURIComponent(q)}&size=5`)) as { objects?: Array<{ package: { name: string; description?: string; date?: string; links?: { npm?: string } }; score?: { final?: number } }> };
    return (j.objects ?? []).map((o) => ({ url: o.package.links?.npm ?? `https://www.npmjs.com/package/${o.package.name}`, title: o.package.name, origin: "npm", snippet: (o.package.description ?? "").slice(0, 300), at: o.package.date ? Date.parse(o.package.date) : null, weight: o.score?.final ? Math.round(o.score.final * 100) : null }));
  },
};

/** Which sources answer which kind of question. "web" is the AI's web search (깊게 only). */
export const ROUTES: Record<ResearchKind, string[]> = {
  local: [],
  similar: ["github", "hn", "web"],
  tech: ["github", "npm", "hn", "web"],
  paper: ["openalex", "arxiv"],
  risk: ["wikipedia", "hn", "openalex", "web"],
  users: ["hn", "web"],
  concept: ["wikipedia", "openalex"],
};

const ORIGIN_WEIGHT: Record<string, number> = { project: 1.3, "other-project": 1.1, web: 1.1, openalex: 1, arxiv: 1, github: 1, hn: 0.9, wikipedia: 0.8, npm: 0.8 };

const STOP = new Set(["프로젝트", "목적", "위한", "하는", "있는", "우리", "그리고", "에서", "으로", "the", "and", "for", "with", "that", "this", "from", "into", "our", "app", "service", "서비스", "기능", "사용자", "만들기", "만든다", "하기", "여러", "사람", "사람이", "모든", "같은", "통해", "대한", "정도"]);

/** The words of a purpose that carry meaning, most specific first. */
export function keyTerms(text: string, n = 6): string[] {
  const words = (text.match(/[A-Za-z][A-Za-z0-9+.#-]{1,}|[가-힣]{2,}/g) ?? []).map((w) => w.replace(/(하게|하고|하는|한다|합니다|해서|하며|한|된|되는|되게|에서|으로|을|를|이|가|은|는|의|에|와|과|로)$/u, "")).filter((w) => w.length >= 2 && !STOP.has(w.toLowerCase()));
  const count = new Map<string, number>();
  for (const w of words) count.set(w, (count.get(w) ?? 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length).slice(0, n).map(([w]) => w);
}

export function planHeuristic(purpose: string): { questions: ResearchQuestion[]; assumptions: string[] } {
  // What is in brackets is an example or a name, not the point.
  const k = keyTerms(purpose.replace(/\s*\([^)]*\)|\s*\[[^\]]*\]/g, ""));
  const names = keyTerms((purpose.match(/\(([^)]*)\)/g) ?? []).join(" ")).filter((w) => /^[A-Za-z]/.test(w));
  const core = k.slice(0, 3).join(" ") || purpose.slice(0, 40);
  const plain = purpose.replace(/\s*\([^)]*\)|\s*\[[^\]]*\]/g, "").replace(/\s+/g, " ").trim();
  const label = `"${plain.length > 44 ? `${plain.slice(0, plain.lastIndexOf(" ", 44) > 20 ? plain.lastIndexOf(" ", 44) : 44)}…` : plain}"`;
  const latin = [...k.filter((w) => /^[A-Za-z]/.test(w)), ...names].slice(0, 4).join(" ");
  const qs = (extra: string[]) => [...new Set([core, ...extra, latin].map(cleanQuery).filter(Boolean))].slice(0, 3);
  const questions: ResearchQuestion[] = [
    { id: "q1", kind: "local", text: "우리 프로젝트(와 내 다른 프로젝트)에 이미 있는 것과 빈 곳은?", why: "이미 한 것을 다시 하지 않고 빈 곳부터", queries: qs([]) },
    { id: "q2", kind: "similar", text: `${label}와 비슷한 서비스·오픈소스는 무엇이고 어떻게 하나?`, why: "차별점과 따라 할 점", queries: qs([`${core} open source`, `${core} alternative`]) },
    { id: "q3", kind: "tech", text: `${label}에 쓸 핵심 기술 선택지와 장단점은?`, why: "기술 결정의 근거", queries: qs([`${core} library`, `${core} framework`]) },
    { id: "q4", kind: "paper", text: `${label} 관련 연구와 근거는?`, why: "주장과 설계의 근거", queries: qs([`${core} study`, `${core} evaluation`]) },
    { id: "q5", kind: "risk", text: `${label}의 위험·규제·보안 쟁점은?`, why: "출시 전에 막힐 곳", queries: qs([`${core} privacy`, `${core} security`]) },
    { id: "q6", kind: "users", text: `${label} 같은 도구에서 사용자는 실제로 무엇을 불편해하고 무엇을 칭찬하나?`, why: "만들 이유와 우선순위", queries: qs([`${core} problems`, `${core} review`]) },
  ];
  return { questions, assumptions: ["AI 없이 틀로 만든 질문입니다. 검색어는 목적의 핵심 낱말에서 뽑았습니다."] };
}

export const PLAN_SYSTEM = `너는 꼼꼼한 리서치 설계자다. 프로젝트 목적과 지금 프로젝트가 가진 것(자료)을 보고, 목적을 이루는 데 꼭 답해야 할 질문 4~7개를 만든다.
- 질문 종류(kind): local(우리 코드·문서에 이미 있는 것), similar(비슷한 서비스·오픈소스), tech(기술 선택), paper(연구·근거), risk(위험·규제·보안), users(실제 사용자 반응), concept(개념 정리). local은 꼭 하나.
- 각 질문마다 검색어 2~4개: 한국어 1~2개와 영어 1~2개. 영어 검색어는 학술·GitHub에서 실제 쓰이는 용어로. 고유명사·숫자를 살린다.
- 목적이 모호하면 assumptions에 가정을 적는다. 개인 정보·경로·비밀값은 검색어에 넣지 않는다.
JSON 하나로만: {"questions":[{"text":"","kind":"","why":"","queries":[""]}],"assumptions":[""]}`;

export const SYNTH_SYSTEM = `너는 엄격한 리서치 분석가다. 번호 붙은 자료만 근거로, 질문마다 한국어로 답한다.
- 주장(claim) 하나는 한 문장. 문장마다 근거 자료 번호를 cites에 넣는다. 자료에 없는 내용은 쓰지 않는다. 숫자·이름은 자료 그대로.
- 자료끼리 다르면 contradictions에 적는다. 자료가 모자라면 gaps에 무엇을 더 찾아야 하는지 적는다. 확신도(confidence)는 자료의 양·질로 high/mid/low.
- 우리 프로젝트 자료(출처 project)와 바깥 자료를 이어서, 목적에 비춰 다음에 할 일(nextActions) 3~6개를 구체적으로.
- 홍보 문구·이모지 금지.
JSON 하나로만: {"summary":"3~5문장","answers":[{"question":"질문 id","claims":[{"text":"","cites":[1]}],"confidence":"mid","gaps":[""]}],"contradictions":[""],"nextActions":[""]}`;

function json<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as T;
  } catch {
    return null;
  }
}

const KINDS: ResearchKind[] = ["local", "similar", "tech", "paper", "risk", "users", "concept"];

export function normalizePlan(j: { questions?: Array<{ text?: string; kind?: string; why?: string; queries?: string[] }>; assumptions?: string[] } | null, purpose: string): { questions: ResearchQuestion[]; assumptions: string[] } | null {
  if (!j?.questions?.length) return null;
  const questions = j.questions
    .filter((q) => q.text)
    .slice(0, 7)
    .map((q, i) => ({
      id: `q${i + 1}`,
      text: q.text!.slice(0, 200),
      kind: (KINDS.includes(q.kind as ResearchKind) ? q.kind : "concept") as ResearchKind,
      why: (q.why ?? "").slice(0, 160),
      queries: [...new Set((q.queries ?? []).map(cleanQuery).filter(Boolean))].slice(0, 4),
    }))
    .map((q) => (q.queries.length ? q : { ...q, queries: [cleanQuery(keyTerms(purpose).slice(0, 3).join(" "))] }));
  if (!questions.some((q) => q.kind === "local")) questions.unshift({ id: "q0", kind: "local", text: "우리 프로젝트에 이미 있는 것과 빈 곳은?", why: "이미 한 것부터", queries: [cleanQuery(purpose.slice(0, 60))] });
  return { questions, assumptions: (j.assumptions ?? []).map((a) => String(a).slice(0, 200)).slice(0, 5) };
}

export function normUrl(u: string): string {
  return u.replace(/^https?:\/\/(www\.)?/, "").replace(/[#?].*$/, "").replace(/\/$/, "").toLowerCase();
}

export function scoreOf(s: Raw, q: ResearchQuestion, now = Date.now()): number {
  const want = new Set(terms(`${q.text} ${q.queries.join(" ")}`));
  if (!want.size) return 0;
  const have = new Set(terms(`${s.title} ${s.snippet}`));
  let hit = 0;
  for (const w of want) if (have.has(w)) hit++;
  const rel = hit / Math.sqrt(want.size);
  const pop = s.weight ? Math.min(0.5, Math.log10(1 + s.weight) / 8) : 0;
  const age = s.at ? Math.max(0, 1 - (now - s.at) / (6 * 365 * 86_400_000)) * 0.2 : 0;
  return Math.round((rel * (ORIGIN_WEIGHT[s.origin] ?? 1) + pop + age) * 1000) / 1000;
}

/** Checks each claim against the sources it cites. */
export function checkClaims(claims: Array<{ text: string; cites: number[] }>, sources: ResearchSource[]): ResearchClaim[] {
  const byN = new Map(sources.map((s) => [s.n, s]));
  return claims.map((c) => {
    const cites = [...new Set(c.cites.filter((n) => Number.isInteger(n)))];
    if (!cites.length) return { text: c.text, cites: [], check: "none" as const };
    const real = cites.filter((n) => byN.has(n));
    const words = new Set(terms(c.text));
    const supported = real.some((n) => {
      const s = byN.get(n)!;
      const t = new Set(terms(`${s.title} ${s.snippet}`));
      let hit = 0;
      for (const w of words) if (t.has(w)) hit++;
      return hit >= Math.min(2, Math.max(1, Math.floor(words.size / 6)));
    });
    return { text: c.text, cites: real, check: real.length === cites.length && supported ? ("ok" as const) : ("weak" as const) };
  });
}

/** The AI's web search through the local Claude Code CLI: read-only tools, no shell, no edits. */
export function claudeWebSearch(timeoutMs = 180_000): (question: string, queries: string[]) => Promise<Raw[]> {
  return (question, queries) =>
    new Promise((resolve, reject) => {
      const prompt = `다음 질문에 답할 만한 웹 자료를 WebSearch로 찾아라(필요하면 WebFetch로 확인). 검색어 예: ${queries.join(" / ")}
질문: ${question}
믿을 만한 1차 자료(공식 문서·기사·논문·실제 사용자 글)를 우선해 최대 6개. 자료 내용을 요약할 때 원문에 있는 말만.
JSON 하나로만 답하라: {"sources":[{"url":"","title":"","snippet":"원문에서 질문과 관련된 핵심 2~3문장","date":"YYYY-MM-DD 또는 빈 문자열"}]}`;
      const isWin = process.platform === "win32";
      const args = ["-p", "--output-format", "json", "--allowedTools", "WebSearch", "WebFetch", "--disallowedTools", "Bash", "Edit", "Write", "NotebookEdit"];
      const child = spawn(isWin ? "cmd.exe" : "claude", isWin ? ["/d", "/s", "/c", `claude ${args.join(" ")}`] : args, { windowsHide: true, windowsVerbatimArguments: isWin, stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error("웹 검색 시간 초과"));
      }, timeoutMs);
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (d: string) => (out += d));
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on("close", () => {
        clearTimeout(timer);
        let text = out;
        try {
          const p = JSON.parse(out) as { result?: string; is_error?: boolean };
          if (p.is_error) return reject(new Error(String(p.result ?? "claude error").slice(0, 200)));
          text = p.result ?? out;
        } catch {
          /* raw text */
        }
        const j = json<{ sources?: Array<{ url?: string; title?: string; snippet?: string; date?: string }> }>(text);
        resolve(
          (j?.sources ?? [])
            .filter((s) => s.url && /^https?:\/\//.test(s.url))
            .slice(0, 6)
            .map((s) => ({ url: s.url!, title: (s.title || s.url!).slice(0, 200), origin: "web", snippet: (s.snippet ?? "").slice(0, 600), at: s.date && Date.parse(s.date) ? Date.parse(s.date) : null, weight: null })),
        );
      });
      feed(child.stdin, prompt);
    });
}

export interface ResearchDeps {
  dir: string;
  brain: Brain | null;
  fetch?: Fetch;
  /** Project knowledge search (the root's own, and other known projects). */
  local: (root: string | null, query: string) => { own: KnowledgeHit[]; others: Array<KnowledgeHit & { project: string }> };
  /** What the project already is, for planning: wiki or README excerpt, main fields, recent decisions. */
  context: (root: string | null, purpose: string) => string;
  webSearch?: ((question: string, queries: string[]) => Promise<Raw[]>) | null;
  saver?: () => boolean;
  onDone?: (run: ResearchRun) => void;
}

export class ResearchStore {
  private runs = new Map<string, ResearchRun>();

  constructor(private d: ResearchDeps) {
    try {
      for (const f of fs.readdirSync(d.dir)) {
        if (!f.endsWith(".json")) continue;
        try {
          const r = JSON.parse(fs.readFileSync(path.join(d.dir, f), "utf8")) as ResearchRun;
          // A run cut off by a restart is not left "running" forever.
          if (r.state === "running") Object.assign(r, { state: "error", error: "러너가 다시 시작되어 멈췄습니다", endedAt: r.startedAt });
          this.runs.set(r.id, r);
        } catch {
          /* broken file */
        }
      }
    } catch {
      /* first run */
    }
  }

  list(): Array<Pick<ResearchRun, "id" | "purpose" | "root" | "depth" | "state" | "step" | "progress" | "startedAt" | "endedAt" | "by" | "previous"> & { sources: number; questions: number }> {
    return [...this.runs.values()]
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, 50)
      .map((r) => ({ id: r.id, purpose: r.purpose, root: r.root, depth: r.depth, state: r.state, step: r.step, progress: r.progress, startedAt: r.startedAt, endedAt: r.endedAt, by: r.by, previous: r.previous, sources: r.sources.length, questions: r.questions.length }));
  }

  get(id: string): ResearchRun | null {
    return this.runs.get(id) ?? null;
  }

  private save(r: ResearchRun): void {
    try {
      fs.mkdirSync(this.d.dir, { recursive: true });
      fs.writeFileSync(path.join(this.d.dir, `${r.id}.json`), JSON.stringify(r), "utf8");
    } catch {
      /* memory still has it */
    }
  }

  /** Starts a run and returns at once; poll get(id). */
  start(input: { purpose: string; root: string | null; depth: "quick" | "deep"; previous?: string | null }): ResearchRun {
    const purpose = redactSecrets(input.purpose.trim()).slice(0, 2000);
    const r: ResearchRun = {
      id: `rs-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${randomUUID().slice(0, 6)}`,
      purpose,
      root: input.root,
      depth: input.depth,
      state: "running",
      step: "질문 설계 중",
      progress: 0.05,
      startedAt: Date.now(),
      endedAt: null,
      by: "heuristic",
      questions: [],
      sources: [],
      answers: [],
      summary: "",
      contradictions: [],
      nextActions: [],
      assumptions: [],
      failures: [],
      previous: input.previous ?? null,
    };
    this.runs.set(r.id, r);
    this.save(r);
    void this.run(r).catch((e: Error) => {
      Object.assign(r, { state: "error", error: e.message.slice(0, 300), endedAt: Date.now(), step: "실패" });
      this.save(r);
    });
    return r;
  }

  /** Runs the whole pipeline (exported for tests through start + wait). */
  private async run(r: ResearchRun): Promise<void> {
    const f = this.d.fetch ?? fetch;
    const brain = this.d.saver?.() ? null : this.d.brain;
    const useBrain = brain && brain.kind !== "heuristic";
    // 1. plan
    const ctx = this.d.context(r.root, r.purpose);
    let plan = useBrain ? normalizePlan(json(await brain!.complete(PLAN_SYSTEM, [{ role: "user", content: `목적:\n${r.purpose}\n\n지금 프로젝트가 가진 것:\n${ctx || "(없음)"}` }]).catch(() => null)), r.purpose) : null;
    if (plan) r.by = "brain";
    plan ??= planHeuristic(r.purpose);
    r.questions = plan.questions;
    r.assumptions = plan.assumptions;
    Object.assign(r, { step: `자료 모으는 중 (질문 ${r.questions.length}개)`, progress: 0.15 });
    this.save(r);

    // 2. gather
    const raw = new Map<string, Raw & { qs: Map<string, number> }>();
    const keep = (s: Raw, q: ResearchQuestion) => {
      const k = normUrl(s.url);
      const sc = scoreOf(s, q);
      const e = raw.get(k) ?? { ...s, qs: new Map<string, number>() };
      e.qs.set(q.id, Math.max(e.qs.get(q.id) ?? 0, sc));
      raw.set(k, e);
    };
    const jobs: Array<() => Promise<void>> = [];
    for (const q of r.questions) {
      // The project's own knowledge answers every question a little, and "local" ones fully.
      const loc = this.d.local(r.root, `${q.text} ${q.queries.join(" ")}`);
      for (const h of loc.own.slice(0, q.kind === "local" ? 6 : 2)) keep({ url: `project:${h.ref}#${h.id}`, title: `${h.title}`, origin: "project", snippet: h.text.slice(0, 500), at: h.at || null, weight: null }, q);
      for (const h of loc.others.slice(0, q.kind === "local" ? 4 : 1)) keep({ url: `other:${h.project}:${h.ref}#${h.id}`, title: `${h.project}: ${h.title}`, origin: "other-project", snippet: h.text.slice(0, 500), at: h.at || null, weight: null }, q);
      for (const origin of ROUTES[q.kind]) {
        if (origin === "web") {
          if (r.depth !== "deep" || !this.d.webSearch || !useBrain) continue;
          jobs.push(async () => {
            try {
              for (const s of await this.d.webSearch!(q.text, q.queries)) keep(s, q);
            } catch (e) {
              r.failures.push({ origin: "web", error: (e as Error).message.slice(0, 160) });
            }
          });
          continue;
        }
        // Each source gets the queries in the language it serves best; quick runs use one query.
        // English-only sources get the English words of a query; Korean ones the whole query.
        const english = origin === "openalex" || origin === "arxiv" || origin === "npm" || origin === "hn";
        const qs = [...new Set(q.queries.map((x) => (english ? (x.match(/[A-Za-z][A-Za-z0-9+.#-]*/g) ?? []).join(" ") : x)).filter((x) => x.trim().length >= 3))];
        for (const query of qs.slice(0, r.depth === "deep" ? 2 : 1)) {
          jobs.push(async () => {
            try {
              for (const s of await SOURCES[origin](f, query)) keep(s, q);
            } catch (e) {
              const msg = (e as Error).name === "AbortError" ? "시간 초과" : (e as Error).message.slice(0, 120);
              if (!r.failures.some((x) => x.origin === origin && x.error === msg)) r.failures.push({ origin, error: msg });
            }
          });
        }
      }
    }
    let done = 0;
    const total = jobs.length || 1;
    const pool = Array.from({ length: Math.min(5, jobs.length) }, async () => {
      for (let job = jobs.shift(); job; job = jobs.shift()) {
        await job();
        done++;
        r.progress = 0.15 + 0.55 * (done / total);
      }
    });
    await Promise.all(pool);

    // 3. rank: per question the best few, then numbered once.
    const prev = r.previous ? this.runs.get(r.previous) : null;
    const prevUrls = new Set(prev?.sources.map((s) => normUrl(s.url)) ?? []);
    const chosen = new Map<string, ResearchSource>();
    for (const q of r.questions) {
      const best = [...raw.entries()].filter(([, s]) => (s.qs.get(q.id) ?? 0) > 0).sort((a, b) => b[1].qs.get(q.id)! - a[1].qs.get(q.id)!).slice(0, q.kind === "local" ? 6 : 5);
      for (const [k, s] of best) {
        const e = chosen.get(k) ?? { n: 0, url: s.url, title: s.title, origin: s.origin, snippet: s.snippet, at: s.at, weight: s.weight, score: 0, questions: [], isNew: prev ? !prevUrls.has(k) : undefined };
        e.questions.push(q.id);
        e.score = Math.max(e.score, s.qs.get(q.id)!);
        chosen.set(k, e);
      }
    }
    r.sources = [...chosen.values()].sort((a, b) => b.score - a.score).slice(0, 45).map((s, i) => ({ ...s, n: i + 1 }));
    Object.assign(r, { step: "정리하는 중", progress: 0.75 });
    this.save(r);

    // 4. write and 5. check
    const ofQ = (id: string) => r.sources.filter((s) => s.questions.includes(id));
    let wrote = false;
    if (useBrain && r.sources.length) {
      const material = r.sources.map((s) => `[${s.n}] (${s.origin}${s.at ? ` ${new Date(s.at).toISOString().slice(0, 10)}` : ""}${s.weight ? `, 무게 ${s.weight}` : ""}) ${s.title}\n${s.snippet}`).join("\n\n");
      const qText = r.questions.map((q) => `${q.id} [${q.kind}] ${q.text}`).join("\n");
      const j = json<{ summary?: string; answers?: Array<{ question?: string; claims?: Array<{ text?: string; cites?: number[] }>; confidence?: string; gaps?: string[] }>; contradictions?: string[]; nextActions?: string[] }>(
        await brain!.complete(SYNTH_SYSTEM, [{ role: "user", content: `목적:\n${r.purpose}\n\n질문:\n${qText}\n\n자료:\n${material}`.slice(0, 90_000) }]).catch(() => null),
      );
      if (j?.answers?.length) {
        wrote = true;
        r.summary = redactSecrets(j.summary ?? "").slice(0, 1500);
        r.answers = r.questions.map((q) => {
          const a = j.answers!.find((x) => x.question === q.id);
          const claims = checkClaims((a?.claims ?? []).filter((c) => c.text).map((c) => ({ text: redactSecrets(c.text!).slice(0, 400), cites: Array.isArray(c.cites) ? c.cites.map(Number) : [] })), r.sources);
          const weak = claims.filter((c) => c.check !== "ok").length;
          let confidence = (["high", "mid", "low"].includes(a?.confidence ?? "") ? a!.confidence : "low") as ResearchAnswer["confidence"];
          // Confidence cannot be higher than the evidence: few sources or weak citations lower it.
          if (ofQ(q.id).length < 2 || weak > claims.length / 2) confidence = "low";
          else if (confidence === "high" && (weak > 0 || ofQ(q.id).length < 4)) confidence = "mid";
          return { question: q.id, claims, confidence, gaps: (a?.gaps ?? []).map((g) => String(g).slice(0, 200)).slice(0, 4) };
        });
        r.contradictions = (j.contradictions ?? []).map((x) => String(x).slice(0, 300)).slice(0, 6);
        r.nextActions = (j.nextActions ?? []).map((x) => String(x).slice(0, 300)).slice(0, 8);
      }
    }
    if (!wrote) {
      r.answers = r.questions.map((q) => {
        const ss = ofQ(q.id).slice(0, 3);
        return { question: q.id, claims: ss.map((s) => ({ text: `${s.title}: ${s.snippet.slice(0, 160)}`, cites: [s.n], check: "ok" as const })), confidence: "low" as const, gaps: ss.length ? ["AI 요약 없이 모은 자료입니다. 원문을 읽어 보세요."] : ["찾은 자료가 없습니다. 검색어를 바꾸거나 깊게 조사하세요."] };
      });
      r.summary = `질문 ${r.questions.length}개, 자료 ${r.sources.length}건${r.failures.length ? `(실패한 출처 ${[...new Set(r.failures.map((x) => x.origin))].join(", ")})` : ""}.`;
      if (r.by === "brain") r.by = "heuristic";
    }
    Object.assign(r, { state: "done", step: "끝", progress: 1, endedAt: Date.now() });
    this.save(r);
    this.d.onDone?.(r);
  }
}

export function researchMarkdown(r: ResearchRun): string {
  const d = (t: number | null) => (t ? new Date(t).toISOString().slice(0, 10) : "");
  const mark = { ok: "", weak: " (근거 약함)", none: " (근거 없음)" } as const;
  const lines = [`# 조사: ${r.purpose.split("\n")[0].slice(0, 80)}`, "", `<!-- devhub-research id=${r.id} at=${r.startedAt} by=${r.by} depth=${r.depth} -->`, "", `목적: ${r.purpose}`, "", r.summary, ""];
  if (r.assumptions.length) lines.push("가정: " + r.assumptions.join(" / "), "");
  for (const q of r.questions) {
    const a = r.answers.find((x) => x.question === q.id);
    lines.push(`## ${q.text}`, "", `확신도 ${a?.confidence ?? "low"} · ${q.why}`, "");
    for (const c of a?.claims ?? []) lines.push(`- ${c.text}${c.cites.length ? ` [${c.cites.join(", ")}]` : ""}${mark[c.check]}`);
    for (const g of a?.gaps ?? []) lines.push(`- 더 찾을 것: ${g}`);
    lines.push("");
  }
  if (r.contradictions.length) lines.push("## 서로 다른 자료", "", ...r.contradictions.map((x) => `- ${x}`), "");
  if (r.nextActions.length) lines.push("## 다음에 할 일", "", ...r.nextActions.map((x) => `- ${x}`), "");
  lines.push("## 자료", "", ...r.sources.map((s) => `${s.n}. [${s.title}](${s.url.startsWith("http") ? s.url : "#"}) (${s.origin}${s.at ? `, ${d(s.at)}` : ""})${s.isNew ? " 새 자료" : ""}`));
  if (r.failures.length) lines.push("", "실패한 출처: " + r.failures.map((x) => `${x.origin}(${x.error})`).join(", "));
  return lines.join("\n");
}
