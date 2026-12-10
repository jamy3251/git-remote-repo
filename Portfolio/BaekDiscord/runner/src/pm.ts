import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { PmDecision, PmProposal, PmTask, WorkLogEntry } from "./protocol.js";
import { redactSecrets } from "./security.js";
import { cleanAllowCommands } from "./supervisor/allowlist.js";

/**
 * The project manager AI's files and prompts. One PM per project: a project opts in by having
 * `.devhub/brief.md` (the direction a person writes). The PM keeps `.devhub/plan.md` and writes a
 * record per decision in `.devhub/decisions/`, all in the project so the team shares them through git.
 * What only this PC needs (open proposals, consultations in flight) stays in the runner.
 */

export const PM_DIR = ".devhub";
export const BRIEF_FILE = "brief.md";
export const PLAN_FILE = "plan.md";
export const DECISION_DIR = "decisions";
export const CONSULT_BEGIN = "CONSULT_BEGIN";
export const CONSULT_END = "CONSULT_END";
const MAX_TASKS = 60;

export const BRIEF_TEMPLATE = `# 프로젝트 방향

PM AI가 이 문서를 기준으로 다음 작업을 제안하고, 작업 중인 AI의 질문에 답합니다. 짧게 써도 됩니다.

## 목표
- (이 프로젝트로 이루려는 것)

## 지금 집중할 것
- (이번 주, 이번 단계에서 할 일)

## 지키기
- 커밋·푸시·배포·삭제·새 의존성 추가는 사람이 정한다
- (코딩 규칙, 꼭 지킬 것)

## 하지 않기
- (범위 밖, 손대지 말 곳)

## 완료 기준
- (무엇이 되면 끝인지)
`;

/** Nearest folder at or above `cwd` (not above `stopAt`) that has `.devhub/brief.md`. */
export function findPmRoot(cwd: string, stopAt: string | null = null): string | null {
  let dir = path.resolve(cwd);
  const stop = stopAt ? path.resolve(stopAt) : null;
  for (let i = 0; i < 40; i++) {
    if (fs.existsSync(path.join(dir, PM_DIR, BRIEF_FILE))) return dir;
    if (dir === stop) return null;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
  return null;
}

export function readBrief(root: string): string {
  try {
    return fs.readFileSync(path.join(root, PM_DIR, BRIEF_FILE), "utf8");
  } catch {
    return "";
  }
}

/** Start a PM for a project: a brief to fill in (an existing one is kept). */
export function initBrief(root: string, text?: string): string {
  const file = path.join(root, PM_DIR, BRIEF_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (text !== undefined) fs.writeFileSync(file, text.replace(/\r\n/g, "\n").slice(0, 20_000));
  else if (!fs.existsSync(file)) fs.writeFileSync(file, BRIEF_TEMPLATE);
  return file;
}

const MARK: Record<PmTask["status"], string> = { todo: " ", doing: "~", done: "x", dropped: "-" };
const STATUS_OF: Record<string, PmTask["status"]> = { " ": "todo", "~": "doing", x: "done", X: "done", "-": "dropped" };

/** `- [ ] title`, `- [~] title (세션 abc123)`, `- [x] title`, `- [-] title`. Other lines are ignored. */
export function parsePlan(text: string): PmTask[] {
  const tasks: PmTask[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*[-*]\s+\[([ ~xX-])\]\s+(.+?)\s*$/);
    if (!m) continue;
    let title = m[2];
    let sessionId: string | null = null;
    const s = title.match(/\s*\(세션 ([A-Za-z0-9_-]{4,64})\)$/);
    if (s) {
      sessionId = s[1];
      title = title.slice(0, s.index).trim();
    }
    if (title) tasks.push({ title: title.slice(0, 200), status: STATUS_OF[m[1]], sessionId });
  }
  return tasks.slice(0, MAX_TASKS);
}

/** Open proposals shown under the plan so the team sees them in git too; not checkboxes, so they never read back as tasks. */
export type PlanProposal = { name: string; reason: string };

export function renderPlan(tasks: PmTask[], note: string | null, now = Date.now(), proposals: PlanProposal[] = []): string {
  const day = new Date(now).toISOString().slice(0, 10);
  const lines = ["# 계획", "", `PM AI가 고칩니다. 사람이 고쳐도 됩니다(다음 검토 때 읽음). 마지막 갱신 ${day}.`, ""];
  if (note) lines.push(`> ${note.replace(/\s+/g, " ").slice(0, 300)}`, "");
  for (const t of tasks.slice(0, MAX_TASKS)) lines.push(`- [${MARK[t.status]}] ${t.title.replace(/\s+/g, " ")}${t.sessionId ? ` (세션 ${t.sessionId})` : ""}`);
  if (proposals.length) {
    lines.push("", "## 제안됨", "", "PM이 다음 작업으로 제안했고 아직 아무도 시작하지 않았습니다. 관제 화면에서 시작하거나 넘깁니다.", "");
    for (const p of proposals.slice(0, 5)) lines.push(`- 제안: ${p.name.replace(/\s+/g, " ").slice(0, 120)}${p.reason ? ` — ${p.reason.replace(/\s+/g, " ").slice(0, 200)}` : ""}`);
  }
  return `${lines.join("\n")}\n`;
}

export function readPlan(root: string): PmTask[] {
  try {
    return parsePlan(fs.readFileSync(path.join(root, PM_DIR, PLAN_FILE), "utf8"));
  } catch {
    return [];
  }
}

export function writePlan(root: string, tasks: PmTask[], note: string | null, now = Date.now(), proposals: PlanProposal[] = []): void {
  const file = path.join(root, PM_DIR, PLAN_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, renderPlan(tasks, note, now, proposals));
}

/** Decisions already taken, newest first, as one line each (for the PM's prompt). */
export function listDecisionLines(root: string, limit = 10): string[] {
  const dir = path.join(root, PM_DIR, DECISION_DIR);
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith(".md"));
  } catch {
    return [];
  }
  return names
    .sort()
    .reverse()
    .slice(0, limit)
    .map((n) => {
      const text = fs.readFileSync(path.join(dir, n), "utf8");
      const q = text.match(/^#\s+(.+)$/m)?.[1] ?? n;
      const d = text.match(/^## 결정\s*\n+([^\n]+)/m)?.[1] ?? "";
      return `${n.slice(0, 10)} ${q}${d ? ` → ${d}` : ""}`;
    });
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "decision";

/** Write the record of a decision the person took; returns its path relative to the project. */
export function writeDecision(root: string, d: PmDecision, chosen: string, by: string, now = Date.now()): string {
  const day = new Date(now).toISOString().slice(0, 10);
  const dir = path.join(root, PM_DIR, DECISION_DIR);
  fs.mkdirSync(dir, { recursive: true });
  let name = `${day}-${slug(d.question)}.md`;
  for (let i = 2; fs.existsSync(path.join(dir, name)); i++) name = `${day}-${slug(d.question)}-${i}.md`;
  const lines = [`# ${d.question.replace(/\s+/g, " ")}`, "", `${day} · 결정한 사람 ${by}`, "", "## 결정", "", chosen.replace(/\s+/g, " "), ""];
  if (d.why) lines.push("## 왜 물었나", "", d.why, "");
  if (d.summary) lines.push("## PM 정리", "", d.summary, "");
  if (d.options.length) lines.push("## 선택지", "", ...d.options.map((o, i) => `${i + 1}. ${o}${d.recommended === i ? " (PM 추천)" : ""}`), "");
  for (const o of d.opinions) if (o.answer) lines.push(`## ${o.reviewer === "codex" ? "Codex" : "Claude"} 의견`, "", o.answer.trim(), "");
  fs.writeFileSync(path.join(dir, name), redactSecrets(`${lines.join("\n").trimEnd()}\n`));
  return path.posix.join(PM_DIR, DECISION_DIR, name);
}

// ---- The PM's review: brief + plan + what just happened → updated plan, next task, decision to take ----

export const PM_SYSTEM = `당신은 소프트웨어 프로젝트의 PM(프로젝트 매니저) AI입니다. 사람이 쓴 "프로젝트 방향"을 기준으로 계획을 관리하고, 작업하는 AI(Claude Code, Codex)에게 줄 다음 작업을 제안합니다. 사람은 제안을 보고 한 번 눌러 시작합니다.

원칙:
- 방향 문서의 목표·지키기·하지 않기 안에서만 제안한다. 방향 밖이거나 사람이 정할 일(제품 방향, 비용, 배포, 삭제, 커밋·푸시)은 제안하지 않고 decision 또는 ask_user로 올린다.
- 다음 작업은 한 번에 하나, 30분 안에 끝낼 수 있는 크기. 이미 진행 중이거나 제안된 일과 겹치지 않게.
- 결과가 실패했거나 불확실하면 확인·수정 작업을 먼저 제안한다.
- 설계 선택처럼 되돌리기 어려운 결정이 필요하면 decision으로 올린다(두 AI의 의견을 받아 사람이 고른다). 사소한 선택은 직접 정한다.
- "팀 기억"은 팀이 확정한 결정·사실·규칙·용어다. 계획과 제안이 이를 어기지 않게 한다.
- 계획(plan)은 전체 목록을 다시 쓴다. 끝난 일은 done, 그만둔 일은 dropped, 하고 있는 일은 doing. 15개 이내로 유지.

다음 작업의 prompt는 지시서로 쓴다: 목표 / 할 일(먼저 관련 파일을 읽고 현재 동작 확인) / 지키기(커밋·푸시·삭제·배포·새 의존성은 하지 않음) / 완료 기준 / 보고(바꾼 파일, 결과, 남은 문제).
preset: 파일을 고치는 일은 "claude-print", 대화가 길게 필요하면 "claude", 다른 시각의 검토·조사는 "codex-exec".
allow: "claude-print"는 셸 명령이 막혀 있다. 테스트·빌드처럼 그 작업에 꼭 필요한 명령이 있으면 정확한 명령을 최대 3개 넣는다(예: "node --test api/refund.test.js", "npm test"). 사람이 시작을 누르면 그 세션에서 이 명령만 허용된다. 연결 기호(&&, |, ;)·따옴표·삭제·배포·설치 명령은 넣지 않는다. 필요 없으면 [].
memory: 앞으로의 세션이 계속 알아야 할 것(팀이 정한 규칙, 코드에 대해 확인된 사실, 프로젝트 용어)을 이번 결과에서 새로 알게 됐을 때만 최대 2개. 사람이 확인해야 확정된다. 이미 팀 기억에 있는 것, 이번 작업에만 해당하는 것, 추측은 넣지 않는다. 없으면 [].

JSON 하나만 출력한다:
{"note":"프로젝트 상황 한 줄","plan":[{"title":"...","status":"todo|doing|done|dropped"}],"next":{"reason":"왜 이 일인지","name":"짧은 이름","goal":"완료 기준 한 줄","prompt":"지시서","preset":"claude-print","allow":["node --test api/x.test.js"]} 또는 null,"decision":{"question":"정해야 할 것","why":"왜 지금"} 또는 null,"ask_user":"사람에게 물을 것" 또는 null,"memory":[{"kind":"rule|fact|term|decision","topic":"짧은 주제","text":"한 줄"}]}`;

export interface PmReviewInput {
  brief: string;
  tasks: PmTask[];
  decisions: string[];
  handoffContext: string;
  entry: WorkLogEntry | null;
  running: Array<{ name: string; goal: string | null; state: string }>;
  openProposals: PmProposal[];
  pendingDecisions: PmDecision[];
  /** Confirmed team memory, as lines. */
  memory?: string;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

export function reviewPrompt(i: PmReviewInput): string {
  const parts = ["## 프로젝트 방향 (사람이 씀)", clip(i.brief.trim(), 6000), "", "## 지금 계획"];
  parts.push(i.tasks.length ? i.tasks.map((t) => `- [${t.status}] ${t.title}`).join("\n") : "(아직 없음)");
  if (i.memory) parts.push("", "## 팀 기억 (팀이 확정함)", clip(i.memory, 3000));
  if (i.decisions.length) parts.push("", "## 이미 내린 결정", ...i.decisions.map((d) => `- ${d}`));
  if (i.handoffContext) parts.push("", "## 최근 인계 기록", clip(i.handoffContext, 3000));
  if (i.running.length) parts.push("", "## 지금 돌고 있는 세션", ...i.running.map((r) => `- ${r.name}: ${r.state}${r.goal ? ` (목표: ${r.goal})` : ""}`));
  if (i.openProposals.length) parts.push("", "## 사람이 아직 시작하지 않은 제안", ...i.openProposals.map((p) => `- ${p.name}: ${p.goal}`));
  if (i.pendingDecisions.length) parts.push("", "## 아직 정하지 않은 결정", ...i.pendingDecisions.map((d) => `- ${d.question}`));
  if (i.entry) {
    const e = i.entry;
    parts.push(
      "",
      "## 방금 끝난 세션",
      `이름: ${e.name} · 결과: ${e.status}${e.exitCode !== null ? ` (코드 ${e.exitCode})` : ""}${e.stopReason ? ` · ${e.stopReason}` : ""}`,
      `목표: ${e.goal ?? "(없음)"}`,
      `요약: ${e.summary}`,
      `바뀐 파일: ${e.git?.files.length ? e.git.files.slice(0, 30).join(", ") : "없음"}`,
      "마지막 출력:",
      "```",
      ...e.tail.slice(-30).map((l) => l.slice(0, 300)),
      "```",
    );
  } else parts.push("", "(사람이 검토를 요청함: 지금 상태를 보고 계획과 다음 작업을 정하세요.)");
  return redactSecrets(parts.join("\n"));
}

export interface PmReviewResult {
  note: string | null;
  plan: PmTask[] | null;
  next: Omit<PmProposal, "id" | "createdAt" | "status" | "sessionId"> | null;
  decision: { question: string; why: string } | null;
  askUser: string | null;
  /** Entries the PM thinks the team should remember; a person confirms them. */
  memory: Array<{ kind: string; topic: string; text: string }>;
}

const PRESETS = new Set(["claude-print", "claude", "codex-exec"]);
const str = (v: unknown, n: number) => (typeof v === "string" ? v.trim().slice(0, n) : "");

/** Parse the PM's JSON answer; anything malformed is dropped rather than guessed. */
export function parseReview(text: string): PmReviewResult | null {
  const a = text.indexOf("{");
  const b = text.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text.slice(a, b + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
  const statuses = new Set(["todo", "doing", "done", "dropped"]);
  const plan = Array.isArray(raw.plan)
    ? (raw.plan as unknown[])
        .map((t) => (t && typeof t === "object" ? (t as Record<string, unknown>) : null))
        .filter((t): t is Record<string, unknown> => !!t && !!str(t.title, 200))
        .map((t) => ({ title: str(t.title, 200), status: (statuses.has(t.status as string) ? t.status : "todo") as PmTask["status"] }))
        .slice(0, MAX_TASKS)
    : null;
  let next: PmReviewResult["next"] = null;
  if (raw.next && typeof raw.next === "object") {
    const n = raw.next as Record<string, unknown>;
    const prompt = str(n.prompt, 8000);
    const name = str(n.name, 60);
    if (prompt && name) {
      const preset = (PRESETS.has(n.preset as string) ? n.preset : "claude-print") as PmProposal["preset"];
      next = { reason: str(n.reason, 400), name, goal: str(n.goal, 300), prompt, preset, allow: preset === "codex-exec" ? [] : cleanAllowCommands(n.allow).slice(0, 3) };
    }
  }
  let decision: PmReviewResult["decision"] = null;
  if (raw.decision && typeof raw.decision === "object") {
    const d = raw.decision as Record<string, unknown>;
    const question = str(d.question, 300);
    if (question) decision = { question, why: str(d.why, 500) };
  }
  const memory = Array.isArray(raw.memory)
    ? (raw.memory as unknown[])
        .map((m) => (m && typeof m === "object" ? (m as Record<string, unknown>) : null))
        .filter((m): m is Record<string, unknown> => !!m && !!str(m.text, 400))
        .map((m) => ({ kind: str(m.kind, 20), topic: str(m.topic, 60), text: str(m.text, 400) }))
        .slice(0, 2)
    : [];
  return { note: str(raw.note, 300) || null, plan, next, decision, askUser: str(raw.ask_user, 400) || null, memory };
}

/**
 * Carry the session a task belongs to over to the new plan (the PM rewrites titles freely, so match
 * by title), and keep a task the PM started as doing until its session ends.
 */
export function mergePlan(prev: PmTask[], next: PmTask[]): PmTask[] {
  const byTitle = new Map(prev.map((t) => [t.title, t]));
  return next.map((t) => {
    const old = byTitle.get(t.title);
    return old?.sessionId ? { ...t, sessionId: old.sessionId } : t;
  });
}

export function newProposal(p: PmReviewResult["next"] & object, now = Date.now()): PmProposal {
  return { id: randomUUID().slice(0, 8), createdAt: now, status: "open", sessionId: null, ...p };
}

// ---- Asking two AIs about a decision ----

export function consultPrompt(question: string, why: string, brief: string, tasks: PmTask[], decisions: string[]): string {
  return redactSecrets(
    [
      "이 프로젝트에서 정해야 할 것이 있습니다. 파일을 고치지 말고, 필요하면 코드를 읽어 보고 의견만 주세요.",
      "",
      `## 정할 것\n${question}`,
      why ? `\n## 왜 지금\n${why}` : "",
      "",
      "## 프로젝트 방향",
      clip(brief.trim(), 4000),
      "",
      "## 지금 계획",
      tasks.length ? tasks.map((t) => `- [${t.status}] ${t.title}`).join("\n") : "(없음)",
      decisions.length ? `\n## 이미 내린 결정\n${decisions.map((d) => `- ${d}`).join("\n")}` : "",
      "",
      `답은 아래 형식으로 마지막에 한 번만 쓰세요. ${CONSULT_BEGIN}과 ${CONSULT_END} 줄은 그대로.`,
      CONSULT_BEGIN,
      "추천: (한 줄)",
      "선택지: (생각한 선택지들, 한 줄씩 - 로)",
      "이유: (두세 줄)",
      "위험: (이 추천의 약점, 한두 줄)",
      CONSULT_END,
    ]
      .filter((l) => l !== "")
      .join("\n"),
  );
}

/** The answer block of a consulted AI's output, or its last lines when it did not use the block. */
export function extractConsult(raw: string): string {
  const text = raw.replace(/\r/g, "");
  const a = text.lastIndexOf(`${CONSULT_BEGIN}\n`);
  if (a >= 0) {
    const b = text.indexOf(CONSULT_END, a);
    if (b > a) return text.slice(a + CONSULT_BEGIN.length + 1, b).trim().slice(0, 4000);
  }
  return text
    .split("\n")
    .filter((l) => l.trim() && !l.startsWith("[runner]"))
    .slice(-25)
    .join("\n")
    .slice(0, 4000);
}

export const SYNTH_SYSTEM = `당신은 프로젝트 PM AI입니다. 두 AI(Claude, Codex)가 같은 질문에 낸 의견을 비교해 사람이 고르기 쉽게 정리합니다. 두 의견이 같으면 그렇다고, 다르면 무엇이 갈리는지 분명히 쓰세요. 프로젝트 방향에 맞는 쪽을 추천하되 근거를 대세요.
JSON 하나만 출력: {"options":["선택지 1","선택지 2"],"recommended":0,"summary":"두세 줄 정리(합의점, 갈리는 점, 추천 이유)"}`;

export function synthPrompt(d: PmDecision, brief: string): string {
  return redactSecrets(
    [`## 정할 것\n${d.question}`, d.why ? `\n## 왜\n${d.why}` : "", "\n## 프로젝트 방향", clip(brief.trim(), 3000), ...d.opinions.map((o) => `\n## ${o.reviewer === "codex" ? "Codex" : "Claude"} 의견\n${o.answer || "(답 없음)"}`)].join("\n"),
  );
}

export function parseSynth(text: string): { options: string[]; recommended: number | null; summary: string } | null {
  const a = text.indexOf("{");
  const b = text.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    const raw = JSON.parse(text.slice(a, b + 1)) as Record<string, unknown>;
    const options = Array.isArray(raw.options) ? raw.options.map((o) => str(o, 300)).filter(Boolean).slice(0, 6) : [];
    const r = Number(raw.recommended);
    return { options, recommended: Number.isInteger(r) && r >= 0 && r < options.length ? r : null, summary: str(raw.summary, 1200) };
  } catch {
    return null;
  }
}
