import type { CrewCandidate, CrewMember, CrewRecord, CrewRole, CrewTask, CrewTier } from "./protocol.js";

/**
 * The crew: every kind of AI that can take part in a project's work, and who gets which task.
 *
 * Members come from what this PC has: CLI agents (a strong and a cheap Claude, Codex, read-only
 * reviewers), a local OpenAI-compatible model if one answers, and "a web LLM" that a person feeds by
 * copy and paste. Tools speaking MCP (Claude Desktop, Cursor, Gemini CLI) join the board by name.
 *
 * Routing picks, for each task, the cheapest member that can take its role, with three rules on top:
 * risky code goes to a strong model, a review goes to a different vendor than the work it checks,
 * and a cheap member that keeps failing at a role is passed over for the next step up.
 */

export const ROLE_LABEL: Record<CrewRole, string> = { code: "코드", test: "테스트", review: "검토", research: "조사", plan: "계획", docs: "문서", summarize: "요약", triage: "분류" };
export const ROLES = Object.keys(ROLE_LABEL) as CrewRole[];
/** Roles that change files: never given to a member that cannot write. */
export const WRITE_ROLES: ReadonlySet<CrewRole> = new Set(["code", "test", "docs"]);
const TIER_RANK: Record<CrewTier, number> = { free: 0, low: 1, mid: 2, high: 3 };
/** A rough cost of one task per tier, before any record exists (USD, API list price of the work). */
export const TIER_USD: Record<CrewTier, number> = { free: 0, low: 0.04, mid: 0.25, high: 0.5 };
/** A person copying and pasting costs time: counted when ordering, never shown as money. */
const PASTE_EFFORT = 0.15;

export interface RosterOptions {
  claude: boolean;
  codex: boolean;
  /** A local OpenAI-compatible endpoint that answered (base URL ending in /v1), and its model. */
  local?: { endpoint: string; model: string } | null;
}

export function buildRoster(o: RosterOptions): CrewMember[] {
  const missing = (bin: string) => `${bin}가 이 PC에 없습니다`;
  const out: CrewMember[] = [
    { id: "claude-strong", name: "Claude Code", kind: "cli", vendor: "anthropic", roles: ["code", "test", "plan", "review", "research", "docs"], tier: "high", writes: true, available: o.claude, note: o.claude ? "기본 모델, 프롬프트 1회" : missing("claude"), preset: "claude-print", model: null },
    { id: "claude-light", name: "Claude Haiku", kind: "cli", vendor: "anthropic", roles: ["docs", "summarize", "triage", "research"], tier: "low", writes: true, available: o.claude, note: o.claude ? "싼 모델(haiku), 프롬프트 1회" : missing("claude"), preset: "claude-print", model: "haiku" },
    { id: "codex", name: "Codex", kind: "cli", vendor: "openai", roles: ["code", "test", "review", "research", "docs"], tier: "mid", writes: true, available: o.codex, note: o.codex ? "codex exec" : missing("codex"), preset: "codex-exec", model: null },
    { id: "claude-reviewer", name: "Claude 검토", kind: "cli", vendor: "anthropic", roles: ["review", "research"], tier: "mid", writes: false, available: o.claude, note: o.claude ? "읽기 전용(계획 모드, Claude가 고른 계획 모델)" : missing("claude"), preset: "claude-review", model: null },
    { id: "codex-reviewer", name: "Codex 검토", kind: "cli", vendor: "openai", roles: ["review", "research"], tier: "mid", writes: false, available: o.codex, note: o.codex ? "읽기 전용 샌드박스" : missing("codex"), preset: "codex-review", model: null },
    {
      id: "local",
      name: o.local ? `로컬 모델 (${o.local.model})` : "로컬 모델",
      kind: "local",
      vendor: "local",
      roles: ["summarize", "triage"],
      tier: "free",
      writes: false,
      available: !!o.local,
      note: o.local ? o.local.endpoint : "Ollama(11434)·LM Studio(1234)가 켜져 있지 않습니다. CREW_LOCAL_URL로 지정할 수 있습니다",
      endpoint: o.local?.endpoint ?? null,
      model: o.local?.model ?? null,
    },
    {
      // Claude Code's tools with this PC's model thinking: real file work at no API cost (slower, weaker).
      id: "local-coder",
      name: o.local ? `Claude Code + 로컬 (${o.local.model})` : "Claude Code + 로컬",
      kind: "cli",
      vendor: "local",
      roles: ["code", "test", "docs", "review", "research", "plan"],
      tier: "free",
      writes: true,
      available: !!o.local && o.claude,
      note: !o.local ? "Ollama가 켜져 있지 않습니다" : !o.claude ? missing("claude") : `${o.local.endpoint.replace(/\/v1$/, "")} · Anthropic 호환 API`,
      preset: "claude-local",
      model: o.local?.model ?? null,
      localOnly: true,
    },
    { id: "web", name: "웹 LLM (붙여넣기)", kind: "web", vendor: "other", roles: ["research", "plan", "summarize"], tier: "free", writes: false, available: true, note: "ChatGPT·Claude·Gemini 웹에 꾸러미를 붙이고 답을 다시 붙입니다" },
  ];
  return out;
}

/** Records keyed "member:role". */
export type RecordBook = Map<string, CrewRecord>;

export function recordOf(book: RecordBook, member: string, role: CrewRole): CrewRecord {
  return book.get(`${member}:${role}`) ?? { member, role, done: 0, failed: 0, avgUsd: null };
}

/** A member that failed this role at least twice and more often than it succeeded is passed over. */
export function struggling(r: CrewRecord): boolean {
  return r.failed >= 2 && r.failed > r.done;
}

export function estimate(m: CrewMember, role: CrewRole, book: RecordBook): number {
  const r = recordOf(book, m.id, role);
  return r.avgUsd !== null && r.done + r.failed >= 2 ? r.avgUsd : TIER_USD[m.tier];
}

export interface RouteContext {
  /** Vendors of the members that did the work this task checks (for a review). */
  checkedVendors?: string[];
  /** A board kept on this PC: members marked localOnly may be picked. */
  local?: boolean;
}

/** Members that can take a task, cheapest suitable first, each with the reason. */
export function route(task: Pick<CrewTask, "role" | "risk">, roster: CrewMember[], book: RecordBook, ctx: RouteContext = {}): CrewCandidate[] {
  const role = task.role;
  let pool = roster.filter((m) => m.available && m.roles.includes(role) && (!WRITE_ROLES.has(role) || m.writes) && (!m.localOnly || ctx.local === true));
  if (!pool.length) return [];
  const reasons = new Map<string, string[]>();
  const say = (id: string, text: string) => reasons.set(id, [...(reasons.get(id) ?? []), text]);

  // Risky code and tests go to a strong model.
  if (task.risk === "high" && (role === "code" || role === "test")) {
    const strong = pool.filter((m) => TIER_RANK[m.tier] >= TIER_RANK.mid);
    if (strong.length) {
      pool = strong;
      for (const m of pool) say(m.id, "위험한 작업이라 강한 모델");
    }
  }
  // A review by another company's model: the same model does not check its own work.
  const checked = new Set(ctx.checkedVendors ?? []);
  if (role === "review" && checked.size) {
    const other = pool.filter((m) => !checked.has(m.vendor));
    if (other.length) {
      pool = other;
      for (const m of pool) say(m.id, "작업한 쪽과 다른 회사 모델이 검토");
    }
  }
  // Passing over a member that keeps failing at this role (the step up a cascade would take).
  const skipped: string[] = [];
  const steady = pool.filter((m) => {
    const bad = struggling(recordOf(book, m.id, role));
    if (bad) skipped.push(m.name);
    return !bad;
  });
  if (steady.length) pool = steady;

  const order = (m: CrewMember) => estimate(m, role, book) + (m.kind === "web" ? PASTE_EFFORT : 0);
  // At the same cost, work that changes nothing goes to a member that cannot change anything (least privilege).
  const readOnlyFirst = (m: CrewMember) => (WRITE_ROLES.has(role) ? 0 : m.writes ? 1 : 0);
  const ranked = [...pool].sort((a, b) => order(a) - order(b) || readOnlyFirst(a) - readOnlyFirst(b) || TIER_RANK[b.tier] - TIER_RANK[a.tier] || successRate(book, b.id, role) - successRate(book, a.id, role));
  return ranked.map((m, i) => {
    const r = recordOf(book, m.id, role);
    const parts = [...(reasons.get(m.id) ?? [])];
    if (i === 0) parts.push(ranked.length > 1 ? "할 수 있는 참여자 중 가장 쌈" : "이 일을 할 수 있는 유일한 참여자");
    if (i === 0 && skipped.length) parts.push(`${skipped.join(", ")}는 이 일에서 실패가 잦아 한 단계 올림`);
    if (r.done + r.failed > 0) parts.push(`${ROLE_LABEL[role]} ${r.done}번 성공 · ${r.failed}번 실패`);
    if (m.kind === "web") parts.push("사람이 붙여넣기");
    if (m.kind === "local") parts.push("무료(이 PC)");
    return { member: m.id, estUsd: round(estimate(m, role, book)), why: parts.join(" · ") };
  });
}

function successRate(book: RecordBook, member: string, role: CrewRole): number {
  const r = recordOf(book, member, role);
  return r.done + r.failed ? r.done / (r.done + r.failed) : 0.5;
}

/** The most a task would cost on the strongest member that can take it (for the "all top model" comparison). */
export function topEstimate(role: CrewRole, roster: CrewMember[], book: RecordBook): number {
  const able = roster.filter((m) => m.available && m.roles.includes(role) && (!WRITE_ROLES.has(role) || m.writes) && m.kind !== "web" && m.kind !== "local");
  if (!able.length) return 0;
  const strongest = able.reduce((a, b) => (TIER_RANK[b.tier] > TIER_RANK[a.tier] ? b : a));
  return round(estimate(strongest, role, book));
}

export function addRecord(book: RecordBook, member: string, role: CrewRole, ok: boolean, usd: number | null): void {
  const r = { ...recordOf(book, member, role) };
  const n = r.done + r.failed;
  if (ok) r.done += 1;
  else r.failed += 1;
  if (usd !== null) r.avgUsd = round(r.avgUsd === null ? usd : (r.avgUsd * n + usd) / (n + 1));
  book.set(`${member}:${role}`, r);
}

/** A success already counted turned out to be a failure (a review found the work was not done). */
export function flipRecord(book: RecordBook, member: string, role: CrewRole): void {
  const r = recordOf(book, member, role);
  if (r.done < 1) return addRecord(book, member, role, false, null);
  book.set(`${member}:${role}`, { ...r, done: r.done - 1, failed: r.failed + 1 });
}

const round = (n: number) => Math.round(n * 1000) / 1000;
