/**
 * What every AI in the office is doing, read from the runner's real state.
 * Pure: the same input always gives the same scene, so the rules are unit-tested
 * (web/test/office-behavior.test.ts) and the 3D world only animates what this decides.
 *
 * One character per AI: each session (Claude Code, Codex, shell...), each crew member working
 * without a session (local model, web AI), each debate participant, and the permanent 총괄 AI.
 */
import type {
  ChangeReport,
  ChatTurn,
  CrewBoard,
  CrewKind,
  CrewTask,
  SessionInfo,
  SessionLink,
  SupervisorEvent,
  WorkLogEntry,
} from "@/lib/runner/protocol";

export type OfficeKind = "claude" | "codex" | "local" | "web" | "shell" | "custom" | "boss";
export type Activity = "typing" | "thinking" | "waiting" | "error" | "done" | "idle" | "debating" | "visiting" | "stopped";
export type Tone = "accent" | "warn" | "danger" | "ok" | "muted";

/** Where a character wants to be; layout.ts turns it into a reserved position. */
export type Spot =
  | { at: "desk" }
  | { at: "whiteboard" }
  | { at: "person" }
  | { at: "meeting"; seat: number }
  /** Beside the desk of another character (its id). */
  | { at: "visit"; desk: string };

export interface Said {
  text: string;
  at: number;
}

export interface OfficeAgent {
  id: string;
  name: string;
  kind: OfficeKind;
  source: "session" | "crew" | "debate" | "boss";
  activity: Activity;
  stateLabel: string;
  tone: Tone;
  spot: Spot;
  /** Short word over the head: "기다림", "오류". */
  marker: string | null;
  /** Speech bubble with the real words, while fresh. */
  bubble: Said | null;
  /** The last thing it said, kept for the side panel after the bubble fades. */
  lastSaid: Said | null;
  /** Written on its whiteboard while thinking. */
  board: string | null;
  folder: string | null;
  sessionId: string | null;
  task: string | null;
  /** Another character it turns to (a linked conversation). */
  facing: string | null;
  /** Last line of output (sessions). */
  lastLine: string | null;
  /** Sorting key so desk numbers are handed out in a stable order. */
  order: number;
}

export interface OfficeDoc {
  id: string;
  kind: "work" | "report" | "verdict";
  title: string;
  body: string;
  /** Report status in words, or the work result. */
  status: string | null;
  tone: Tone;
  /** The character that brings it to the table or pins it (an agent id). */
  by: string;
  at: number;
}

export interface OfficeScene {
  agents: OfficeAgent[];
  docs: OfficeDoc[];
}

/** A debate as `GET /runner/debates` returns it (runner/src/debate.ts). */
export interface DebateLite {
  id: string;
  topic: string;
  cwd: string;
  participants: Array<{ id: string; kind: "claude" | "codex" | "local" | "web"; label: string; model?: string | null }>;
  rounds: number;
  moderator: string;
  state: "running" | "waiting-web" | "done" | "stopped" | "error";
  round: number;
  turns: Array<{ round: number; who: string; text: string; at: number; error?: boolean }>;
  verdict: string | null;
  createdAt: number;
  updatedAt?: number;
}

export interface CrewMemberLite {
  id: string;
  name: string;
  kind: CrewKind;
  vendor: "anthropic" | "openai" | "google" | "local" | "other";
}

export interface OfficeInput {
  now: number;
  sessions: SessionInfo[];
  worklog: WorkLogEntry[];
  links: SessionLink[];
  boards: CrewBoard[];
  members: CrewMemberLite[];
  debates: DebateLite[];
  /** null: the runner has no reports route (yet). */
  reports: ChangeReport[] | null;
  chat: ChatTurn[];
  chatBusy: boolean;
  events: SupervisorEvent[];
}

export const BOSS_ID = "boss";
/** A bubble stays this long after the words were said. */
export const BUBBLE_MS = 20_000;
/** Output quiet this long while "working" counts as thinking. */
export const QUIET_MS = 20_000;
/** Finished sessions stay in the office this long. */
export const RECENT_MS = 30 * 60_000;
/** A finished debate's people stay at the table this long. */
export const DEBATE_LINGER_MS = 2 * 60_000;
/** A reviewer who found problems stays at the author's desk this long. */
export const VISIT_MS = 60_000;
export const MAX_DOCS = 12;

const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

export function sessionKind(s: Pick<SessionInfo, "agent">): OfficeKind {
  return s.agent === "claude" || s.agent === "codex" || s.agent === "shell" ? s.agent : "custom";
}

export function crewKind(m: Pick<CrewMemberLite, "kind" | "vendor"> | undefined): OfficeKind {
  if (!m) return "custom";
  if (m.kind === "local") return "local";
  if (m.kind === "web") return "web";
  if (m.vendor === "anthropic") return "claude";
  if (m.vendor === "openai") return "codex";
  return "custom";
}

const STATE_WORDS: Record<Activity, { label: string; tone: Tone }> = {
  typing: { label: "작업 중", tone: "accent" },
  thinking: { label: "생각 중", tone: "accent" },
  waiting: { label: "입력 대기", tone: "warn" },
  error: { label: "오류", tone: "danger" },
  done: { label: "완료", tone: "ok" },
  idle: { label: "대기", tone: "muted" },
  debating: { label: "토론 중", tone: "accent" },
  visiting: { label: "검토 의견 전달", tone: "warn" },
  stopped: { label: "종료됨", tone: "muted" },
};

export const REPORT_STATUS: Record<ChangeReport["status"], { label: string; tone: Tone }> = {
  open: { label: "검토 중", tone: "warn" },
  approved: { label: "동의 받음", tone: "accent" },
  committed: { label: "커밋됨", tone: "ok" },
  rejected: { label: "거절됨", tone: "danger" },
  superseded: { label: "새 보고로 바뀜", tone: "muted" },
};

function sessionTitle(s: SessionInfo): string {
  return s.name || s.goal || s.promptLine || s.id;
}

/** What a session's character does, from the supervisor's state and how fresh its output is. */
export function sessionActivity(s: SessionInfo, now: number): Activity {
  switch (s.state) {
    case "waiting_input":
      return "waiting";
    case "error":
      return "error";
    case "done":
      return "done";
    case "killed":
      return "stopped";
    case "idle":
      return s.status === "running" ? "idle" : "stopped";
    case "starting":
      return "typing";
    case "working":
      return s.lastOutputAt !== null && now - s.lastOutputAt > QUIET_MS ? "thinking" : "typing";
  }
  return "idle";
}

function base(a: Partial<OfficeAgent> & Pick<OfficeAgent, "id" | "name" | "kind" | "source" | "activity">): OfficeAgent {
  const w = STATE_WORDS[a.activity];
  return {
    stateLabel: w.label,
    tone: w.tone,
    spot: { at: "desk" },
    marker: null,
    bubble: null,
    lastSaid: null,
    board: null,
    folder: null,
    sessionId: null,
    task: null,
    facing: null,
    lastLine: null,
    order: 0,
    ...a,
  };
}

function spotFor(activity: Activity): Spot {
  if (activity === "thinking") return { at: "whiteboard" };
  if (activity === "waiting") return { at: "person" };
  return { at: "desk" };
}

function markerFor(activity: Activity): string | null {
  if (activity === "waiting") return "기다림";
  if (activity === "error") return "오류";
  return null;
}

/** Remember a line said by a character; the newest wins. */
function say(a: OfficeAgent, text: string, at: number, now: number) {
  if (!text.trim()) return;
  if (!a.lastSaid || at >= a.lastSaid.at) a.lastSaid = { text: clip(text, 400), at };
  if (now - at <= BUBBLE_MS && (!a.bubble || at >= a.bubble.at)) a.bubble = { text: clip(text, 140), at };
}

export function buildScene(input: OfficeInput): OfficeScene {
  const { now } = input;
  const agents = new Map<string, OfficeAgent>();

  // Sessions: running ones, and finished ones from the last half hour.
  const shown = input.sessions
    .filter((s) => s.status === "running" || (s.endedAt ?? now) > now - RECENT_MS)
    .sort((a, b) => a.createdAt - b.createdAt);
  for (const s of shown) {
    const activity = sessionActivity(s, now);
    agents.set(
      `session:${s.id}`,
      base({
        id: `session:${s.id}`,
        name: sessionTitle(s),
        kind: sessionKind(s),
        source: "session",
        activity,
        spot: spotFor(activity),
        marker: markerFor(activity),
        board: activity === "thinking" ? s.goal || s.promptLine || s.stateReason || sessionTitle(s) : null,
        folder: s.cwd,
        sessionId: s.id,
        task: s.goal || s.promptLine || null,
        lastLine: s.lastLine || null,
        order: s.createdAt,
      }),
    );
  }

  // Crew boards: tasks become work for an existing session's character, or for a member's own character.
  const memberByName = new Map(input.members.map((m) => [m.name, m]));
  const memberById = new Map(input.members.map((m) => [m.id, m]));
  const taskAgent = new Map<string, string>(); // task id -> agent id
  const crewAgentId = (member: string) => `crew:${member}`;
  for (const b of input.boards) {
    for (const t of b.tasks) {
      const sessionAgent = t.sessionId ? agents.get(`session:${t.sessionId}`) : undefined;
      if (sessionAgent) {
        taskAgent.set(t.id, sessionAgent.id);
        if (t.status === "running" || t.status === "paste") {
          sessionAgent.task = t.title;
          if (t.role === "plan" && sessionAgent.activity === "typing") {
            sessionAgent.activity = "thinking";
            sessionAgent.spot = { at: "whiteboard" };
          }
          if (sessionAgent.activity === "thinking") sessionAgent.board = t.title;
        }
        continue;
      }
      const who = t.by ?? t.assignee;
      if (!who) continue;
      const id = crewAgentId(who);
      taskAgent.set(t.id, id);
      if (t.status !== "running" && t.status !== "paste") continue;
      const m = memberById.get(who) ?? memberByName.get(who);
      const activity: Activity = t.status === "paste" ? "waiting" : t.role === "plan" || t.role === "research" ? "thinking" : "typing";
      const a = base({
        id,
        name: m?.name ?? who,
        kind: crewKind(m),
        source: "crew",
        activity,
        spot: spotFor(activity),
        marker: markerFor(activity),
        board: activity === "thinking" ? t.title : null,
        folder: b.root,
        task: t.title,
        order: t.startedAt ?? b.createdAt,
      });
      if (activity === "waiting") a.stateLabel = "붙여넣기 기다림";
      agents.set(id, a);
    }
    if (b.planning) {
      const id = crewAgentId(`반장:${b.root}`);
      agents.set(
        id,
        base({ id, name: "반장", kind: "claude", source: "crew", activity: "thinking", spot: { at: "whiteboard" }, board: b.goal, folder: b.root, task: "할 일 나누기", order: b.createdAt }),
      );
    }
  }

  // Debates: participants of running debates sit at the round table; the speaker talks.
  const debates = input.debates
    .filter((d) => d.state === "running" || d.state === "waiting-web" || now - (d.updatedAt ?? d.createdAt) < DEBATE_LINGER_MS)
    .sort((a, b) => b.createdAt - a.createdAt);
  const docs: OfficeDoc[] = [];
  debates.forEach((d, di) => {
    const live = d.state === "running" || d.state === "waiting-web";
    const last = d.turns.length ? d.turns[d.turns.length - 1] : null;
    d.participants.forEach((p, pi) => {
      const id = `debate:${d.id}:${p.id}`;
      const answered = d.turns.some((t) => t.who === p.id && t.round === d.round);
      const waitingWeb = d.state === "waiting-web" && p.kind === "web" && !answered;
      const activity: Activity = live ? "debating" : d.state === "error" ? "error" : "done";
      const a = base({
        id,
        name: p.label,
        kind: p.kind,
        source: "debate",
        activity,
        spot: { at: "meeting", seat: di === 0 ? pi : -1 },
        marker: waitingWeb ? "기다림" : markerFor(activity),
        folder: d.cwd,
        task: `토론: ${d.topic}`,
        order: d.createdAt,
      });
      if (waitingWeb) {
        a.stateLabel = "웹 AI 답 기다림";
        a.tone = "warn";
      }
      for (const t of d.turns) if (t.who === p.id && !t.error) say(a, t.text, t.at, now);
      // The current speaker keeps talking until the next turn, however long a round takes.
      if (live && last && last.who === p.id && !last.error) a.bubble = { text: clip(last.text, 140), at: last.at };
      else if (live) a.bubble = null;
      agents.set(id, a);
    });
    if (d.verdict) {
      const mod = d.participants.find((p) => p.id === d.moderator) ?? d.participants[0];
      docs.push({
        id: `verdict:${d.id}`,
        kind: "verdict",
        title: `토론 결론: ${clip(d.topic, 40)}`,
        body: clip(d.verdict, 300),
        status: "결론",
        tone: "ok",
        by: mod ? `debate:${d.id}:${mod.id}` : BOSS_ID,
        at: d.updatedAt ?? d.createdAt,
      });
    }
  });

  // Crew thread: the board's conversation becomes bubbles over whoever said it.
  for (const b of input.boards) {
    for (const msg of b.thread) {
      if (msg.kind !== "ai") continue;
      const task = msg.taskId ? b.tasks.find((t) => t.id === msg.taskId) : undefined;
      let speaker = task ? taskAgent.get(task.id) : undefined;
      if (!speaker) {
        const m = memberByName.get(msg.who);
        speaker = m ? (agents.has(crewAgentId(m.id)) ? crewAgentId(m.id) : crewAgentId(m.name)) : msg.who === "반장" ? crewAgentId(`반장:${b.root}`) : undefined;
      }
      let a = speaker ? agents.get(speaker) : undefined;
      // A crew member whose task just ended still comes in to say its result while that is fresh.
      const freshFor = msg.verdict === "fail" ? VISIT_MS : BUBBLE_MS;
      if (!a && speaker && speaker.startsWith("crew:") && now - msg.at <= freshFor) {
        const m = memberById.get(speaker.slice(5)) ?? memberByName.get(msg.who);
        a = base({ id: speaker, name: m?.name ?? msg.who, kind: crewKind(m), source: "crew", activity: "idle", folder: b.root, task: task?.title ?? null, order: msg.at });
        agents.set(speaker, a);
      }
      if (!a) continue;
      say(a, msg.text, msg.at, now);
      // A failed review: the reviewer walks over to the author's desk while it is fresh.
      if (msg.verdict === "fail" && task && now - msg.at <= VISIT_MS) {
        const author = authorOf(task, b.tasks, taskAgent);
        if (author && author !== a.id && agents.has(author) && a.activity !== "debating") {
          a.activity = "visiting";
          a.stateLabel = STATE_WORDS.visiting.label;
          a.tone = STATE_WORDS.visiting.tone;
          a.spot = { at: "visit", desk: author };
          a.marker = null;
        }
      }
    }
  }

  // Linked conversations: both ends turn to each other and the relayed answer is a bubble.
  for (const l of input.links) {
    if (l.status === "ended") continue;
    const ends = (l.members && l.members.length ? l.members : [l.from, l.to]).map((id) => `session:${id}`).filter((id) => agents.has(id));
    if (ends.length < 2) continue;
    ends.forEach((id, i) => {
      const a = agents.get(id)!;
      a.facing = ends[(i + 1) % ends.length];
    });
    for (const m of l.log) {
      if (m.state === "dropped") continue;
      const a = agents.get(`session:${m.from}`);
      if (a) say(a, m.text, m.ts, now);
    }
  }

  // The 총괄 AI: always present at its own desk.
  const boss = base({ id: BOSS_ID, name: "총괄 AI", kind: "boss", source: "boss", activity: input.chatBusy ? "typing" : "idle", task: "관제 대화와 감독", order: -1 });
  if (input.chatBusy) boss.stateLabel = "답 쓰는 중";
  for (const t of input.chat) if (t.role === "assistant") say(boss, t.text, t.ts, now);
  for (const e of input.events) {
    if (e.actor !== "supervisor" || e.level === "info") continue;
    say(boss, e.message, e.ts, now);
  }
  // Something waits for the person: the 총괄 AI goes over too, unless it is busy answering.
  const anyWaiting = [...agents.values()].some((a) => a.activity === "waiting");
  if (anyWaiting && !input.chatBusy) boss.spot = { at: "person" };

  // Documents: finished work (worklog), debate verdicts and change reports.
  for (const w of input.worklog.slice(0, MAX_DOCS)) {
    const failed = w.status === "error" || (w.exitCode !== null && w.exitCode !== 0 && w.status !== "killed");
    docs.push({
      id: `work:${w.id}`,
      kind: "work",
      title: w.name || w.goal || w.id,
      body: clip(w.summary || w.tail.slice(-3).join(" "), 300),
      status: failed ? "실패" : w.status === "killed" ? "멈춤" : "끝",
      tone: failed ? "danger" : w.status === "killed" ? "muted" : "ok",
      by: agents.has(`session:${w.id}`) ? `session:${w.id}` : BOSS_ID,
      at: w.endedAt,
    });
  }
  for (const r of input.reports ?? []) {
    const st = REPORT_STATUS[r.status] ?? { label: r.status, tone: "muted" as Tone };
    docs.push({
      id: `report:${r.id}`,
      kind: "report",
      title: r.title,
      body: clip(r.summary, 300),
      status: st.label,
      tone: st.tone,
      by: BOSS_ID,
      at: r.createdAt,
    });
  }
  docs.sort((a, b) => b.at - a.at);

  const list = [...agents.values()].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  return { agents: [boss, ...list], docs: docs.slice(0, MAX_DOCS) };
}

function authorOf(review: CrewTask, tasks: CrewTask[], taskAgent: Map<string, string>): string | null {
  for (const dep of review.deps) {
    const t = tasks.find((x) => x.id === dep);
    if (!t) continue;
    const a = taskAgent.get(t.id);
    if (a) return a;
  }
  return null;
}

/**
 * New documents since the last scene. On the first scene (known = null) everything is already
 * on the wall. Later, a new document is carried to the table (work, verdicts) or pinned on the
 * wall (reports) by its character before it appears.
 */
export function newDocs(known: Set<string> | null, docs: OfficeDoc[]): { carry: OfficeDoc[]; instant: OfficeDoc[] } {
  if (!known) return { carry: [], instant: docs };
  const fresh = docs.filter((d) => !known.has(d.id));
  return { carry: fresh, instant: [] };
}

/** One-line description of the scene for the list view and screen readers. */
export function describe(a: OfficeAgent): string {
  const parts = [a.stateLabel];
  if (a.task) parts.push(a.task);
  return parts.join(" · ");
}
