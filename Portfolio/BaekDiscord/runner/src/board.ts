import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { CrewBoard, CrewMember, CrewRole, CrewTask, RoomMessage } from "./protocol.js";
import { ROLES, ROLE_LABEL, route, topEstimate, type RecordBook } from "./crew.js";
import { cleanAllowCommands } from "./supervisor/allowlist.js";
import { redactSecrets } from "./security.js";

/**
 * A project's shared work board (`.devhub/board.json`): one goal split into tasks, each with the role
 * it needs, the member routed to it and why, what came out, and notes anyone working on it left.
 * It is a project file so the team (and their AIs) share it through git.
 */

export const BOARD_FILE = path.join(".devhub", "board.json");
export const MAX_TASKS = 8;
export const RESULT_MAX = 1500;

export type Stored = Omit<CrewBoard, "root" | "name" | "estUsd" | "estTopUsd" | "spentUsd" | "ready" | "planning" | "error" | "thread" | "auto"> & { thread?: RoomMessage[]; auto?: boolean };
export const MAX_THREAD = 300;

export function readBoard(root: string): Stored | null {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(root, BOARD_FILE), "utf8")) as Stored;
    if (!raw || typeof raw.goal !== "string" || !Array.isArray(raw.tasks)) return null;
    return raw;
  } catch {
    return null;
  }
}

export function writeBoard(root: string, b: Stored): void {
  const file = path.join(root, BOARD_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ goal: b.goal, createdAt: b.createdAt, auto: b.auto === true, ...(b.localOnly ? { localOnly: true } : {}), tasks: b.tasks, thread: (b.thread ?? []).slice(-MAX_THREAD) }, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, file);
}

/** Tasks that wait for nothing: todo, and every task they depend on is done (or skipped). */
export function readyTasks(tasks: CrewTask[]): CrewTask[] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return tasks.filter((t) => t.status === "todo" && t.deps.every((d) => ["done", "skipped"].includes(byId.get(d)?.status ?? "done")));
}

export function viewBoard(root: string, b: Stored, roster: CrewMember[], book: RecordBook, extra: { planning?: boolean; error?: string | null } = {}): CrewBoard {
  const live = b.tasks.filter((t) => t.status !== "skipped");
  return {
    root,
    name: path.basename(root),
    goal: b.goal,
    createdAt: b.createdAt,
    tasks: b.tasks,
    estUsd: round(live.reduce((s, t) => s + (t.costUsd ?? t.estUsd), 0)),
    estTopUsd: round(live.reduce((s, t) => s + Math.max(t.costUsd ?? 0, topEstimate(t.role, roster, book)), 0)),
    spentUsd: round(b.tasks.reduce((s, t) => s + (t.costUsd ?? 0), 0)),
    ready: readyTasks(b.tasks).map((t) => t.id),
    planning: extra.planning ?? false,
    error: extra.error ?? null,
    thread: Array.isArray(b.thread) ? b.thread : [],
    auto: b.auto === true,
    localOnly: b.localOnly === true,
  };
}

// ---- splitting a goal into tasks ---------------------------------------------------------

export const PLAN_SYSTEM = `당신은 여러 AI가 함께 일하는 작업반의 반장입니다. 목표를 작업으로 나눕니다. 각 작업은 한 참여자가 30분 안에 끝낼 크기이고, 역할 하나만 필요합니다.

역할(role): code(파일을 고쳐 기능·수정), test(테스트 작성·실행), review(바뀐 것을 읽고 검토, 파일 수정 없음), research(코드나 자료를 읽고 조사·정리, 수정 없음), plan(설계·선택지 정리, 수정 없음), docs(문서 작성·수정), summarize(긴 결과를 짧게 정리), triage(목록을 분류·우선순위).

원칙:
- 최소 비용으로 목표에 닿게. 필요 없는 작업을 만들지 않는다. 8개 이하.
- 싼 참여자가 할 수 있게 쪼갠다: 조사·요약·분류·문서는 code와 섞지 말고 따로.
- deps에는 먼저 끝나야 하는 작업의 번호(0부터)를 넣는다. 서로 기다리지 않아도 되는 일은 deps를 비워 동시에 돌게 한다.
- risk: 되돌리기 어렵거나 핵심 로직·보안·데이터를 바꾸면 "high", 나머지 "low".
- 검토 작업은 만들지 않는다. 위험한 코드 뒤 검토는 시스템이 자동으로 붙인다.
- 커밋·푸시·배포·삭제·새 의존성 설치는 작업으로 만들지 않는다(사람이 정함).
- test 작업에서 실행할 명령이 필요하면 allow에 정확한 명령 최대 3개(연결 기호·따옴표 없이).
- 방향 문서와 팀 기억을 지킨다.

JSON 하나만 출력한다:
{"tasks":[{"title":"짧은 제목","role":"code","detail":"무엇을 어디서 어떻게. 먼저 관련 파일을 읽으라고 쓴다","done":"완료 기준 한 줄","deps":[],"risk":"low","allow":[]}]}`;

export function planPrompt(goal: string, ctx: { brief: string; memory: string; members: CrewMember[]; files: string }): string {
  const parts = ["## 목표", goal.trim().slice(0, 2000)];
  if (ctx.brief.trim()) parts.push("", "## 프로젝트 방향", ctx.brief.trim().slice(0, 4000));
  if (ctx.memory) parts.push("", "## 팀 기억(확정)", ctx.memory.slice(0, 2000));
  if (ctx.files) parts.push("", "## 프로젝트 파일(일부)", ctx.files.slice(0, 2500));
  const avail = ctx.members.filter((m) => m.available);
  parts.push("", "## 지금 쓸 수 있는 참여자(참고: 역할별로 싼 쪽이 맡음)", ...avail.map((m) => `- ${m.name}: ${m.roles.map((r) => ROLE_LABEL[r]).join(", ")}${m.writes ? "" : " (읽기 전용)"}`));
  return redactSecrets(parts.join("\n"));
}

const str = (v: unknown, n: number) => (typeof v === "string" ? v.trim().slice(0, n) : "");
const newId = () => randomUUID().slice(0, 6);

/** The planner's JSON into tasks (ids, deps by id). Malformed tasks are dropped, not guessed. */
export function parsePlan(text: string): Array<Pick<CrewTask, "id" | "title" | "role" | "detail" | "done" | "deps" | "risk" | "allow">> | null {
  const a = text.indexOf("{");
  const b = text.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  let raw: { tasks?: unknown };
  try {
    raw = JSON.parse(text.slice(a, b + 1)) as { tasks?: unknown };
  } catch {
    return null;
  }
  if (!Array.isArray(raw.tasks)) return null;
  const items = (raw.tasks as unknown[]).slice(0, MAX_TASKS).map((t) => (t && typeof t === "object" ? (t as Record<string, unknown>) : {}));
  const ids = items.map(() => newId());
  const out = items.map((t, i) => {
    const role = (ROLES as string[]).includes(t.role as string) ? (t.role as CrewRole) : null;
    const title = str(t.title, 80);
    if (!role || !title) return null;
    const deps = Array.isArray(t.deps) ? (t.deps as unknown[]).filter((d): d is number => typeof d === "number" && Number.isInteger(d) && d >= 0 && d < i).map((d) => ids[d]) : [];
    return { id: ids[i], title, role, detail: str(t.detail, 3000) || title, done: str(t.done, 300), deps, risk: t.risk === "high" ? ("high" as const) : ("low" as const), allow: role === "test" ? cleanAllowCommands(t.allow).slice(0, 3) : [] };
  });
  const kept = new Set(out.filter(Boolean).map((t) => t!.id));
  const tasks = out.filter((t): t is NonNullable<typeof t> => !!t).map((t) => ({ ...t, deps: t.deps.filter((d) => kept.has(d)) }));
  return tasks.length ? tasks : null;
}

/**
 * A different vendor's read-only review after each risky code task; tasks that waited for the code
 * now wait for its review too, so a failed review holds them back.
 */
export function withReviews<T extends Pick<CrewTask, "id" | "title" | "role" | "risk" | "deps"> & { auto?: boolean }>(tasks: T[], make: (code: T) => T): T[] {
  const out: T[] = [];
  const reviewOf = new Map<string, string>();
  for (const t of tasks) {
    out.push(t);
    if (t.role === "code" && t.risk === "high") {
      const r = make(t);
      reviewOf.set(t.id, r.id);
      out.push(r);
    }
  }
  return out.map((t) => (t.auto ? t : { ...t, deps: [...new Set(t.deps.flatMap((d) => (reviewOf.has(d) ? [d, reviewOf.get(d)!] : [d])))] }));
}

export function reviewTask(code: Pick<CrewTask, "id" | "title" | "done">): CrewTask {
  return newTask({
    id: newId(),
    title: `검토: ${code.title}`.slice(0, 80),
    role: "review",
    detail: `앞 작업 "${code.title}"에서 바뀐 것을 읽고 검토하세요. git diff로 바뀐 파일을 보고, 완료 기준(${code.done || "앞 작업의 목표"})을 지키는지, 버그·빠진 경우·보안 문제가 있는지 봅니다. 파일은 고치지 않습니다.`,
    done: "통과 또는 고칠 점이 분명함",
    deps: [code.id],
    risk: "low",
    auto: true,
  });
}

/**
 * Fill in routing for tasks not started. In order, so a review sees who took the work it checks; a
 * review is routed again from who actually did that work, unless a person picked its member.
 */
export function assign(tasks: CrewTask[], roster: CrewMember[], book: RecordBook, all = false, local = false): CrewTask[] {
  const out: CrewTask[] = [];
  const byId = new Map<string, CrewTask>();
  for (const t of tasks) {
    const again = all || !t.assignee || (t.role === "review" && t.why !== PICKED);
    let next = t;
    if (t.status === "todo" && again) {
      const checkedVendors = t.role === "review" ? t.deps.map((d) => roster.find((m) => m.id === (byId.get(d)?.by ?? byId.get(d)?.assignee))?.vendor).filter((v): v is CrewMember["vendor"] => !!v) : [];
      const c = route(t, roster, book, { checkedVendors, local })[0];
      next = c ? { ...t, assignee: c.member, why: c.why, estUsd: c.estUsd } : { ...t, assignee: null, why: "이 역할을 맡을 수 있는 참여자가 없습니다", estUsd: 0 };
    }
    out.push(next);
    byId.set(next.id, next);
  }
  return out;
}

/** The reason shown when a person chose the member (routing leaves it alone). */
export const PICKED = "사람이 고름";

// ---- what a member gets ----------------------------------------------------------------

export const RESULT_TAG = "RESULT:";
export const VERDICT_TAG = "VERDICT:";

/**
 * The instruction a member gets. `narrow`: a small local model reads the shared goal as its own job and does
 * every task at once; it gets its task first and the goal last, as context it must not act on.
 */
export function taskPrompt(goal: string, t: CrewTask, tasks: CrewTask[], roster: CrewMember[], forWeb = false, said: string[] = [], narrow = false): string {
  const name = (id: string | null) => roster.find((m) => m.id === id)?.name ?? id ?? "?";
  const before = t.deps.map((d) => tasks.find((x) => x.id === d)).filter((x): x is CrewTask => !!x && x.status === "done");
  const others = tasks.filter((x) => x.id !== t.id && !t.deps.includes(x.id) && x.status !== "skipped");
  const lines = narrow ? [`## 당신이 할 일 (${ROLE_LABEL[t.role]}) — 이것만 합니다`, t.title, t.detail] : ["## 작업반 공동 목표", goal, "", `## 당신이 맡은 일 (${ROLE_LABEL[t.role]})`, t.title, t.detail];
  if (t.done) lines.push(`완료 기준: ${t.done}`);
  if (said.length) lines.push("", "## 사람이 대화방에서 한 말 (최근, 지켜야 함)", ...said.map((x) => `- ${x.slice(0, 400)}`));
  if (before.length) lines.push("", "## 앞 작업 결과 (다른 참여자가 한 일, 그대로 믿지 말고 필요하면 확인)", ...before.map((x) => `- [${name(x.by ?? x.assignee)}] ${x.title}: ${x.result.slice(0, 600) || "(결과 없음)"}`));
  if (others.length) lines.push("", "## 다른 참여자가 맡은 일 (손대지 마세요)", ...others.slice(0, 8).map((x) => `- ${x.title} (${name(x.assignee)}, ${x.status})`));
  lines.push("", "## 함께 일하는 방식", "- 맡은 범위만 합니다. 다른 일은 다른 참여자가 맡았습니다.");
  if (!forWeb) lines.push("- 커밋·푸시·삭제·배포·새 의존성 설치는 하지 않습니다.");
  if (t.role === "review") lines.push("- 파일은 고치지 않습니다.", `- 마지막 줄에 ${VERDICT_TAG} pass 또는 ${VERDICT_TAG} fail <고칠 점 한 줄>`);
  // A test that runs and fails is a finding about the code, not a finished task.
  if (t.role === "test") lines.push("- 테스트를 실행할 수 있으면 실행합니다. 실패한 테스트를 통과시키려고 기대값을 코드에 맞춰 바꾸지 않습니다.", `- 마지막 줄에 ${VERDICT_TAG} pass(모두 통과) 또는 ${VERDICT_TAG} fail <실패한 것과 이유 한 줄>`);
  lines.push(`- 마지막에 ${RESULT_TAG} 한두 줄로 무엇을 했고 다음 사람이 알아야 할 것을 씁니다.`);
  if (narrow) lines.push("", "## 참고: 전체 목표 (이 중 위 \"할 일\" 밖의 부분은 다른 참여자가 합니다. 하지 마세요)", goal);
  if (forWeb) lines.push("- 이 대화창은 프로젝트 파일을 볼 수 없습니다. 위 정보만으로 답하고, 모르는 것은 모른다고 쓰세요.", "- 답은 DevHub 작업판에 그대로 붙여 넣어 다음 참여자가 읽습니다.");
  return redactSecrets(lines.join("\n"));
}

/** The result line a member left, or the tail of what it printed. */
export function extractResult(lines: string[], fallback: string): { result: string; verdict: "pass" | "fail" | null } {
  const text = lines.join("\n");
  // Some CLIs print the instruction back (Codex does): the tags inside it are not answers.
  const lastAnswer = (tag: string, instruction: RegExp): number => {
    for (let i = text.lastIndexOf(tag); i >= 0; i = i > 0 ? text.lastIndexOf(tag, i - 1) : -1) {
      if (!instruction.test(text.slice(i + tag.length, i + tag.length + 40))) return i;
    }
    return -1;
  };
  const vi = lastAnswer(VERDICT_TAG, /^\s*(pass(\(모두 통과\))? 또는|fail <)/);
  const verdictLine = vi >= 0 ? text.slice(vi + VERDICT_TAG.length).split("\n")[0].trim() : "";
  const verdict = /^pass\b/i.test(verdictLine) ? "pass" : /^fail\b/i.test(verdictLine) ? "fail" : null;
  const ri = lastAnswer(RESULT_TAG, /^\s*한두 줄로/);
  let result = ri >= 0 ? text.slice(ri + RESULT_TAG.length).trim() : "";
  // CLI log lines (the runner's own, timestamped tool logs) are not part of what the member said.
  const noise = (l: string) => l.startsWith("[runner]") || /^\d{4}-\d\d-\d\dT[\d:.]+Z?\s+(ERROR|WARN|INFO|DEBUG)\b/.test(l);
  result = result
    .split("\n")
    .filter((l) => !noise(l))
    .join("\n")
    .trim();
  if (!result) result = fallback || lines.filter((l) => l.trim() && !noise(l)).slice(-6).join("\n");
  if (verdict === "fail" && !result.includes(verdictLine)) result = `${verdictLine}\n${result}`;
  return { result: redactSecrets(result).slice(0, RESULT_MAX), verdict };
}

export function newTask(p: Pick<CrewTask, "id" | "title" | "role" | "detail" | "done" | "deps" | "risk"> & { allow?: string[]; auto?: boolean }): CrewTask {
  return { ...p, allow: p.allow ?? [], assignee: null, why: "", estUsd: 0, status: "todo", by: null, sessionId: null, result: "", costUsd: null, notes: [], startedAt: null, endedAt: null };
}

const round = (n: number) => Math.round(n * 1000) / 1000;
