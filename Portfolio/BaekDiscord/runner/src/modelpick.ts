import fs from "node:fs";
import path from "node:path";
import { writeJsonAtomic } from "./store/files.js";

/**
 * Which AI, which model and how hard it should think, picked for the work instead of left to a person:
 * - the work: a design or a bug hunt needs depth, a rename does not;
 * - the room left in the token limits: when the week or the 5-hour window is nearly used, step down, unless
 *   the work cannot be done shallow;
 * - what has worked here before: each model's record per kind of work on this PC moves the choice.
 * Every reason is kept so a person sees why.
 */

export type Depth = "deep" | "normal" | "light";
export type TaskKind = "design" | "debug" | "code" | "test" | "review" | "research" | "docs" | "small";
export type Budget = "plenty" | "normal" | "tight" | "out";
export type PickAgent = "claude" | "codex";

export const KIND_LABEL: Record<TaskKind, string> = { design: "설계", debug: "원인 찾기", code: "구현", test: "시험", review: "검토", research: "조사", docs: "문서", small: "작은 수정" };
export const DEPTH_LABEL: Record<Depth, string> = { deep: "깊게", normal: "보통", light: "가볍게" };
const DEPTHS: Depth[] = ["light", "normal", "deep"];
const step = (d: Depth, by: number): Depth => DEPTHS[Math.min(2, Math.max(0, DEPTHS.indexOf(d) + by))];

/** Claude Code takes model aliases; Codex keeps its own default model and is told how hard to reason. */
export const CLAUDE_MODEL: Record<Depth, string> = { deep: "opus", normal: "sonnet", light: "haiku" };
export const EFFORT: Record<Depth, string> = { deep: "high", normal: "medium", light: "low" };

const RULES: Array<{ kind: TaskKind; re: RegExp }> = [
  { kind: "design", re: /설계|아키텍처|구조를?\s*(바꾸|잡|정)|마이그레이션|migration|architect|redesign|리팩터링|refactor|동시성|concurren|보안|security|권한 모델|데이터 모델|스키마/i },
  { kind: "debug", re: /원인|왜 안|안 ?돼|안 ?됨|깨짐|깨져|버그|오류|에러|실패|crash|bug|error|fail|broken|regression|느려|메모리 누수|leak|flaky|간헐/i },
  { kind: "small", re: /오타|typo|이름 바꾸|rename|문구|글자|색만|여백|간격|버전 올|bump|한 줄/i },
  { kind: "test", re: /시험|테스트|test|e2e|커버리지|coverage/i },
  { kind: "review", re: /검토|리뷰|review|봐 ?줘|점검|audit/i },
  { kind: "research", re: /조사|찾아 ?봐|알아 ?봐|비교해|research|investigate|compare|어떤 게 나|선택지/i },
  { kind: "docs", re: /문서|README|설명서|주석|docs?\b|changelog|정리해 ?줘|요약/i },
  { kind: "code", re: /구현|만들어|추가|기능|implement|add|build|feature|붙여|연결/i },
];
const BASE: Record<TaskKind, Depth> = { design: "deep", debug: "deep", code: "normal", test: "normal", review: "normal", research: "normal", docs: "light", small: "light" };
/** Work that goes wrong when done shallow: the budget never pushes it below this. */
const FLOOR: Record<TaskKind, Depth> = { design: "normal", debug: "normal", code: "light", test: "light", review: "light", research: "light", docs: "light", small: "light" };

export function classify(prompt: string): { kind: TaskKind; depth: Depth; why: string } {
  const t = prompt.trim();
  const hit = RULES.find((r) => r.re.test(t));
  const kind: TaskKind = hit?.kind ?? (t.length < 80 ? "small" : "code");
  let depth = BASE[kind];
  const why = [`${KIND_LABEL[kind]}${hit ? ` ("${(t.match(hit.re)?.[0] ?? "").slice(0, 20)}")` : ""}`];
  // A long request with several parts, or many files named, is bigger than its kind says.
  const parts = t.split(/\n\s*[-*\d]+[.)]?\s|\n\n/).length;
  const files = new Set(t.match(/[\w./-]+\.(?:ts|tsx|js|py|go|rs|java|kt|dart|cs|cpp)\b/g) ?? []).size;
  if (depth !== "deep" && (t.length > 1500 || parts >= 5 || files >= 5)) {
    depth = step(depth, 1);
    why.push("요청이 크고 여러 갈래");
  }
  return { kind, depth, why: why.join(", ") };
}

/** Claude's and Codex's model names → how deep they think. */
export function depthOfModel(model: string | null | undefined, effort?: string | null): Depth | null {
  const m = (model ?? "").toLowerCase();
  const e = (effort ?? "").toLowerCase();
  let d: Depth | null = /opus|fable|mythos|-pro\b|o3\b|o1\b/.test(m) ? "deep" : /haiku|mini|nano|flash|lite/.test(m) ? "light" : m ? "normal" : null;
  if (/^(high|xhigh|max)$/.test(e)) d = d === "light" ? "normal" : "deep";
  else if (/^(low|minimal)$/.test(e) && d) d = step(d, -1);
  else if (!d && e === "medium") d = "normal";
  return d;
}

export interface UsageView {
  week: { percent: number | null; projectedPercent?: number | null; resetsAt?: number | null };
  window: { percent: number | null };
}

export function budgetOf(u: UsageView | null, now = Date.now()): { budget: Budget; why: string } {
  const week = u?.week.percent ?? null;
  const win = u?.window.percent ?? null;
  if (week === null && win === null) return { budget: "normal", why: "토큰 한도를 적어 두지 않아 남은 양을 모릅니다" };
  if ((week ?? 0) >= 95 || (win ?? 0) >= 95) return { budget: "out", why: `거의 다 씀(주간 ${Math.round(week ?? 0)}%, 5시간 ${Math.round(win ?? 0)}%)` };
  const proj = u?.week.projectedPercent ?? null;
  if ((week ?? 0) >= 75 || (win ?? 0) >= 80 || (proj !== null && proj >= 110)) return { budget: "tight", why: `빠듯함(주간 ${Math.round(week ?? 0)}%${proj !== null ? `, 이 속도면 ${Math.round(proj)}%` : ""}, 5시간 ${Math.round(win ?? 0)}%)` };
  // Tokens that reset soon unused are lost: use them.
  const resets = u?.week.resetsAt ?? null;
  if (week !== null && week < 50 && resets !== null && resets - now < 36 * 3_600_000 && resets > now) return { budget: "plenty", why: `곧 초기화되는데 ${Math.round(100 - week)}%가 남음` };
  if ((week ?? 0) < 40 && (win ?? 0) < 40) return { budget: "plenty", why: `여유 있음(주간 ${Math.round(week ?? 0)}%)` };
  return { budget: "normal", why: `보통(주간 ${Math.round(week ?? 0)}%)` };
}

// ---------- what has worked here ----------

export interface StrengthRow {
  agent: PickAgent;
  depth: Depth;
  kind: TaskKind;
  done: number;
  failed: number;
}
const rowKey = (agent: string, depth: string, kind: string) => `${agent}:${depth}:${kind}`;

/** Results per AI, depth and kind of work on this PC: the "강점" the pick learns from. */
export class StrengthBook {
  private rows = new Map<string, StrengthRow>();
  constructor(private readonly file: string | null = null) {
    if (!file) return;
    try {
      for (const r of JSON.parse(fs.readFileSync(file, "utf8")) as StrengthRow[]) if (r && typeof r.agent === "string") this.rows.set(rowKey(r.agent, r.depth, r.kind), r);
    } catch {
      /* nothing yet */
    }
  }
  static at(dataDir: string): StrengthBook {
    return new StrengthBook(path.join(dataDir, "strengths.json"));
  }
  record(agent: PickAgent, depth: Depth, kind: TaskKind, ok: boolean): void {
    const k = rowKey(agent, depth, kind);
    const r = this.rows.get(k) ?? { agent, depth, kind, done: 0, failed: 0 };
    if (ok) r.done += 1;
    else r.failed += 1;
    this.rows.set(k, r);
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      writeJsonAtomic(this.file, [...this.rows.values()]);
    } catch {
      /* a record is a hint, never a reason to fail the work */
    }
  }
  get(agent: PickAgent, depth: Depth, kind: TaskKind): StrengthRow {
    return this.rows.get(rowKey(agent, depth, kind)) ?? { agent, depth, kind, done: 0, failed: 0 };
  }
  list(): StrengthRow[] {
    return [...this.rows.values()].sort((a, b) => b.done + b.failed - (a.done + a.failed));
  }
}
const tries = (r: StrengthRow) => r.done + r.failed;
const rate = (r: StrengthRow) => (tries(r) ? r.done / tries(r) : 0);
/** Failed at least twice and more often than not: the next depth up is tried. */
const struggles = (r: StrengthRow) => r.failed >= 2 && r.failed > r.done;

export interface PickInput {
  prompt: string;
  /** The person chose the AI; only model and depth are picked. */
  agent?: PickAgent | null;
  available: { claude: boolean; codex: boolean };
  usage: UsageView | null;
  book?: StrengthBook | null;
  /** Never below this (taking over work done at that depth). */
  floor?: Depth | null;
  now?: number;
}
export interface Pick {
  agent: PickAgent;
  model: string | null;
  effort: string;
  depth: Depth;
  kind: TaskKind;
  budget: Budget;
  /** A preset that runs this AI interactively. */
  preset: "claude" | "codex";
  why: string[];
  /** Said when the pick could not do what the work needs. */
  warn: string | null;
}

export function autoPick(i: PickInput): Pick | null {
  const c = classify(i.prompt);
  const why = [`일의 종류: ${c.why} → ${DEPTH_LABEL[c.depth]}`];
  let depth = c.depth;
  let warn: string | null = null;
  const b = budgetOf(i.usage, i.now);
  why.push(`토큰: ${b.why}`);
  if (b.budget === "tight" || b.budget === "out") {
    const down = b.budget === "out" ? -2 : -1;
    const next = DEPTHS[Math.max(DEPTHS.indexOf(FLOOR[c.kind]), DEPTHS.indexOf(depth) + down)];
    if (next !== depth) why.push(`토큰이 빠듯해 ${DEPTH_LABEL[next]}로 낮춤`);
    else if (depth !== "light") why.push(`${KIND_LABEL[c.kind]}은 얕게 하면 다시 하게 돼 낮추지 않음`);
    depth = next;
    if (b.budget === "out") warn = "한도가 거의 찼습니다. 지금 시작하면 중간에 멈출 수 있습니다";
  } else if (b.budget === "plenty" && depth === "normal" && (c.kind === "code" || c.kind === "review")) {
    depth = "deep";
    why.push("토큰이 넉넉해 깊게");
  }
  if (i.floor && DEPTHS.indexOf(i.floor) > DEPTHS.indexOf(depth)) {
    depth = i.floor;
    why.push(`앞선 작업과 같은 깊이(${DEPTH_LABEL[i.floor]}) 이상으로`);
  }

  const agents: PickAgent[] = i.agent ? [i.agent] : (["claude", "codex"] as PickAgent[]).filter((a) => i.available[a]);
  if (!agents.length) return null;
  let agent = agents[0];
  if (i.book) {
    // First, between two AIs: the one that clearly does this kind of work better here.
    // (A weak record at this depth is a reason to switch AI before a reason to spend more on the same one.)
    // Between two AIs, the one that clearly does this kind of work better here.
    if (agents.length > 1) {
      const scored = agents.map((a) => ({ a, r: i.book!.get(a, depth, c.kind) })).filter((x) => tries(x.r) >= 3);
      if (scored.length === 2) {
        const [x, y] = scored.sort((p, q) => rate(q.r) - rate(p.r));
        if (rate(x.r) - rate(y.r) >= 0.2) {
          agent = x.a;
          why.push(`여기서 ${KIND_LABEL[c.kind]}은 ${x.a}가 더 잘함(${x.r.done}/${tries(x.r)} 대 ${y.r.done}/${tries(y.r)})`);
        }
      }
    }
    // Step up when this depth keeps failing at this kind of work here.
    const mine = i.book.get(agent, depth, c.kind);
    if (struggles(mine) && depth !== "deep") {
      depth = step(depth, 1);
      why.push(`${agent} ${DEPTH_LABEL[step(depth, -1)]}는 여기서 ${KIND_LABEL[c.kind]}에 ${mine.failed}번 실패해 한 단계 올림`);
    }
  }
  if (!i.agent && agents.length > 1 && !why.some((w) => w.includes("더 잘함"))) why.push(`${agent}: 기록이 모자라 기본값`);
  return { agent, model: agent === "claude" ? CLAUDE_MODEL[depth] : null, effort: EFFORT[depth], depth, kind: c.kind, budget: b.budget, preset: agent, why, warn };
}

/** The tag an automatically chosen session carries, so its end can be recorded. */
export const pickTag = (p: Pick): string => `pick:${p.agent}:${p.depth}:${p.kind}`;
export function parsePickTag(tags: readonly string[] | undefined): { agent: PickAgent; depth: Depth; kind: TaskKind } | null {
  for (const t of tags ?? []) {
    const m = /^pick:(claude|codex):(deep|normal|light):([a-z]+)$/.exec(t);
    if (m && m[3] in KIND_LABEL) return { agent: m[1] as PickAgent, depth: m[2] as Depth, kind: m[3] as TaskKind };
  }
  return null;
}
