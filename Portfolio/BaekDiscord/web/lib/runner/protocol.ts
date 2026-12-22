/**
 * Wire protocol between the DevHub web dashboard and the local runner.
 * Keep this file in sync with web/lib/runner/protocol.ts (this file is a verbatim copy).
 */

export type SessionMode = "pty" | "pipe";
export type SessionStatus = "running" | "exited" | "killed" | "error";

/** What the supervisor believes the agent is doing right now. */
export type AgentState = "starting" | "working" | "waiting_input" | "idle" | "error" | "done" | "killed";

/**
 * How much the supervisor may do on its own for a session.
 * manual: observe only. assist: observe + propose, a human approves. auto: act within the safety rules.
 */
export type Policy = "manual" | "assist" | "auto";

export interface Suggestion {
  id: string;
  createdAt: number;
  /** respond = send `input` to the session; escalate = needs a human; info = nothing to do. */
  kind: "respond" | "escalate" | "info";
  input?: string;
  label: string;
  rationale: string;
  confidence: number;
  source: "heuristic" | "brain";
  /** A Claude permission the allowlist did not cover: the rule that would, and the shared settings file it goes into. */
  allow?: { rule: string; file: string } | null;
}

export interface SessionInfo {
  id: string;
  name: string;
  preset: string;
  command: string;
  cwd: string;
  mode: SessionMode;
  status: SessionStatus;
  pid: number | null;
  exitCode: number | null;
  createdAt: number;
  endedAt: number | null;
  /** bytes of output produced so far */
  bytes: number;
  tags: string[];
  /** Supervisor fields */
  goal: string | null;
  policy: Policy;
  state: AgentState;
  stateReason: string;
  lastOutputAt: number | null;
  /** Last line of output, ANSI-stripped, for list views. */
  lastLine: string;
  suggestion: Suggestion | null;
  /** Current PTY size. A session tagged "pc" is mirrored to a PC console that owns this size. */
  cols: number;
  rows: number;
  /** Which CLI the command starts, read from the command itself (not from the preset name). */
  agent: AgentKind;
  /** A conversation in a terminal (true) or a one-shot run that ends by itself (false). */
  interactive: boolean;
  /** Where `state` came from: a Claude Code hook (certain) or the output tail (an estimate). */
  signal: StateSignal;
  /** First line of the instruction of a run-once session, for a title when it has no name or goal. */
  promptLine?: string | null;
  /** Claude Code's own session id, learned from hooks. null until the first hook arrives. */
  claudeSessionId: string | null;
}

export type AgentKind = "claude" | "codex" | "shell" | "custom";
export type StateSignal = "hook" | "output";

/** A running session whose folder is the same as, above or below the folder of a new session. */
export interface FolderOverlap {
  id: string;
  name: string;
  cwd: string;
  /** Where the running session sits relative to the new one. "root": it runs in the whole work root. */
  relation: "same" | "parent" | "child" | "root";
}

export interface PresetInfo {
  id: string;
  label: string;
  description: string;
  mode: SessionMode;
  /** Whether the preset accepts a free-form prompt (stdin in pipe mode). */
  acceptsPrompt: boolean;
  /** Whether the tool binary was found on PATH. */
  available: boolean;
  /** Runner-internal preset (cross-verification); not offered for new tasks. */
  internal: boolean;
}

export interface CreateSessionRequest {
  preset: string;
  /** Override the preset command (custom preset). */
  command?: string;
  /** Interactive Claude or Codex: go on with that conversation of its own (`--resume <id>` / `codex resume <id>`). */
  resume?: string;
  /** With `resume`: go on in a copy of that conversation, because its own window is still open and would write into it too. */
  fork?: boolean;
  /** Interactive Claude or Codex: the first message, given on its command line (one line, up to 600 characters). */
  initialMessage?: string;
  /** 웹 대화 id: the session starts from that conversation, its brief written into the folder first. */
  webchat?: string;
  cwd?: string;
  name?: string;
  /** For pipe-mode presets: written to stdin then closed. */
  prompt?: string;
  cols?: number;
  rows?: number;
  tags?: string[];
  goal?: string;
  policy?: Policy;
  /** When the session ends, have a different AI review its work. */
  crossReview?: ReviewerId | "auto";
  /** Start even though another writing session runs in the same, a parent or a child folder. */
  allowOverlap?: boolean;
  /** false: do not attach Claude Code hooks to this session (state is then estimated from output). */
  hooks?: boolean;
  /** false: do not put the project's handoff records in front of the instruction or ask for a new one. */
  handoff?: boolean;
  /** Work in a separate git worktree (a branch of its own), then apply or discard the result. */
  worktree?: boolean;
  /** Stop the session after this many minutes. */
  maxMinutes?: number;
  /** Claude: passed as `--max-budget-usd` (run-once) or watched by the runner. Codex: watched, when its model has a price. */
  budgetUsd?: number;
  /** Codex sessions: stop when the tokens it used (input with cached input, plus output) pass this. */
  maxTokens?: number;
  /** When the session limit is reached, wait in the queue instead of failing. */
  queue?: boolean;
  /** Claude sessions: exact shell commands this session may run without asking (`--allowedTools "Bash(cmd)"`). */
  allowCommands?: string[];
  /** Claude and Codex: the model to run (`--model` / `-m`), e.g. "haiku" for cheap work. */
  model?: string;
  /** Claude and Codex: how hard to think (`--effort` / `model_reasoning_effort`): low, medium, high, xhigh, max. */
  effort?: string;
}

/** A session request waiting for a free slot. */
export interface QueuedJob {
  id: string;
  req: CreateSessionRequest;
  queuedAt: number;
  /** Why it is still waiting when it is not the slot limit (a busy folder). */
  waiting: string | null;
}

/** A session that worked in its own git worktree. */
export interface WorktreeInfo {
  /** The repository the worktree belongs to. */
  repoRoot: string;
  /** The worktree folder and the session folder inside it. */
  path: string;
  cwd: string;
  /** The folder the session was asked to work in. */
  original: string;
  branch: string;
  /** Commit the worktree started from: the folder as it was, uncommitted changes included. */
  base?: string;
  /** kept: still there; applied: changes put into the original folder; branched: committed on its branch, worktree removed. */
  state: "kept" | "applied" | "discarded" | "branched";
  /** Last apply or discard failure. */
  error?: string | null;
  /** Something about how it was made (new files that were too many to copy). */
  note?: string | null;
  /** The commit on the branch when it was kept as a branch. */
  commit?: string | null;
  /** The branch was pushed to origin; the pull request opened for it. */
  pushed?: boolean;
  prUrl?: string | null;
  /** Files that changed on both sides when it was applied (3-way merge), with why. */
  conflicts?: string[];
}

/** A shared instruction in a project's `.devhub/templates/<id>.md`. */
export interface TaskTemplate {
  id: string;
  title: string;
  prompt: string;
  goal: string | null;
  preset: string | null;
  /** Blanks to fill when used: `{{이름}}` or `{{이름|기본값}}` in the instruction or goal (built-ins 오늘, 폴더 fill themselves). */
  vars?: Array<{ name: string; default: string | null }>;
}

/** An open GitHub issue of the folder's repository (read with the gh CLI). */
export interface IssueItem {
  number: number;
  title: string;
  body: string;
  url: string;
  labels: string[];
}

export interface SupervisorEvent {
  id: number;
  ts: number;
  sessionId: string | null;
  level: "info" | "warn" | "action" | "error";
  message: string;
  /** Who caused it: supervisor loop, a human in the dashboard, or the control chat. */
  actor: "supervisor" | "human" | "chat" | "system";
}

export interface SupervisorConfig {
  enabled: boolean;
  defaultPolicy: Policy;
  /** Which judgment backend is active. */
  brain: "api" | "claude-cli" | "local" | "heuristic";
  brainModel: string | null;
  notifyWebhook: boolean;
  /** Brain token accounting since the runner started. */
  usage: { brainCalls: number; brainErrors: number; inputTokens: number; outputTokens: number };
  /** From the decision log (docs/designs/devhub-next-20261113.md). Absent when the log is off. */
  metrics?: DecisionMetrics;
  /** Claude Code hook signals since the runner started. `enabled` is false under RUNNER_HOOKS=0. */
  hooks?: { enabled: boolean; received: number; rejected: number };
}

/** A rate with its denominator. `enough` is false below 50 samples: show "표본 부족", not the rate. */
export interface RateStat {
  hit: number;
  total: number;
  rate: number | null;
  enough: boolean;
}

export interface DecisionMetrics {
  decisions: number;
  /** Decisions a person answered (approve, dismiss or typed). */
  answered: number;
  /** Of the engine's proposed answers, how many the person approved unchanged. */
  approval: RateStat;
  /** Of the cases the engine would have sent itself, how often the person answered the same. */
  autoAgreement: RateStat & { undetermined: number };
  /** Median time from "waiting for input" to a person's answer. */
  waitMedianMs: number | null;
  waitSamples: number;
  interventionsToday: number;
  incidents: { autoReverted: number; missedWaits: number };
  autoSent: number;
  writeError?: boolean;
}

export interface GitFileChange {
  path: string;
  /** M, A, D, R, ?, etc. */
  status: string;
  insertions: number;
  deletions: number;
}

export interface GitSummary {
  repoRoot: string;
  branch: string;
  ahead: number;
  behind: number;
  changed: GitFileChange[];
  insertions: number;
  deletions: number;
  recentCommits: Array<{ sha: string; subject: string; when: string }>;
  checkedAt: number;
}

export interface WorkspaceInfo {
  id: string;
  cwd: string;
  git: GitSummary | null;
  /** Output bytes per 30-second bucket, oldest first (last 30 minutes). */
  activity: number[];
}

export interface TunnelStatus {
  provider: "ngrok" | "cloudflared" | null;
  available: { ngrok: boolean; cloudflared: boolean };
  state: "stopped" | "starting" | "running" | "error";
  url: string | null;
  /** SVG for a QR code that opens the dashboard on a phone with the token embedded. */
  qrSvg: string | null;
  error: string | null;
  startedAt: number | null;
  /** Authenticated remote devices that answered the last ping. */
  remoteClients: number;
  /** When the tunnel will close on its own (idle or the absolute cap), or null if it will not. */
  closesAt: number | null;
}

export interface ChatAction {
  tool: string;
  args: Record<string, unknown>;
  result: string;
}

export interface ChatTurn {
  id: number;
  role: "user" | "assistant";
  text: string;
  actions?: ChatAction[];
  ts: number;
}

/** One answer passed along a link. */
export interface LinkMessage {
  id: string;
  ts: number;
  from: string;
  to: string;
  /** The answer, shortened for display. */
  text: string;
  /** Where the answer was read: the Stop hook, the CLI's own file, or the terminal screen. */
  via: "hook" | "file" | "screen";
  /** held: waits until the receiver can take a message. dropped: a newer answer replaced it, or the link stopped. */
  state: "held" | "sent" | "dropped";
}

/** Two AI conversations joined: an answer of one becomes the next message of the other. */
export interface SessionLink {
  id: string;
  from: string;
  to: string;
  /** Answers of `to` go back to `from` as well. */
  both: boolean;
  /** A room of three or more windows speaking in turn (from and to are its first two). */
  members?: string[];
  /** How many answers the link passes before it stops by itself. */
  maxTurns: number;
  turns: number;
  status: "on" | "paused" | "ended";
  endReason: string | null;
  /** What the person joined them for; shown to both AIs. */
  note: string;
  createdAt: number;
  lastAt: number | null;
  /** Session an answer waits for (busy, or asking for a permission), or null. */
  waiting: string | null;
  log: LinkMessage[];
}

export type ClientMessage =
  | { type: "hello"; token: string }
  /** Liveness probe; the runner echoes `t` back in a pong (RTT = now - t). */
  | { type: "ping"; t: number }
  | { type: "list" }
  | { type: "create"; req: CreateSessionRequest; reqId?: string }
  | { type: "attach"; id: string }
  | { type: "detach"; id: string }
  | { type: "input"; ids: string[]; data: string }
  /** owner: sent by the PC console that owns a "pc" session's size (devhubctl claude/attach). */
  | { type: "resize"; id: string; cols: number; rows: number; owner?: boolean }
  | { type: "kill"; ids: string[] }
  | { type: "remove"; ids: string[] }
  | { type: "presets" }
  | { type: "set_goal"; id: string; goal: string | null }
  | { type: "set_policy"; id: string; policy: Policy }
  | { type: "suggestion"; id: string; suggestionId: string; decision: "approve" | "dismiss" | "allow" }
  | { type: "events"; limit?: number }
  | { type: "supervisor"; enabled?: boolean; defaultPolicy?: Policy }
  | { type: "chat"; text: string; confirm?: boolean }
  | { type: "chat_history" }
  | { type: "chat_reset" }
  | { type: "tunnel"; action: "start" | "stop" | "status"; provider?: "ngrok" | "cloudflared" }
  | { type: "workspace"; id: string }
  | { type: "fs"; path?: string; reqId?: string }
  | { type: "refine"; text: string; cwd?: string; reqId?: string }
  | { type: "worklog"; limit?: number; reqId?: string }
  | { type: "worklog_summarize"; id: string; reqId?: string }
  | { type: "cross_review"; id: string; reviewer?: ReviewerId | "auto"; mode?: ReviewMode; reqId?: string }
  | { type: "products"; refresh?: boolean; reqId?: string }
  | { type: "playbook"; query?: string; reqId?: string }
  | { type: "playbook_save"; entry: PlaybookInput; id?: string; reqId?: string }
  | { type: "playbook_draft"; id: string; reqId?: string }
  | { type: "product_update"; path: string; patch: ProductMetaPatch; reqId?: string }
  | { type: "product_insight"; path: string; reqId?: string }
  | { type: "product_ping"; path: string; reqId?: string };

export type ServerMessage =
  | { type: "welcome"; runner: { version: string; platform: string; cwdRoot: string; demo?: boolean } }
  | { type: "pong"; t: number }
  | { type: "sessions"; sessions: SessionInfo[] }
  | { type: "presets"; presets: PresetInfo[] }
  | { type: "created"; session: SessionInfo; reqId?: string }
  | { type: "updated"; session: SessionInfo }
  | { type: "removed"; id: string }
  | { type: "output"; id: string; data: string }
  | { type: "history"; id: string; data: string }
  | { type: "exit"; id: string; exitCode: number | null; status: SessionStatus }
  | { type: "event"; event: SupervisorEvent }
  | { type: "events"; events: SupervisorEvent[] }
  | { type: "supervisor"; config: SupervisorConfig }
  | { type: "chat"; turn: ChatTurn }
  | { type: "chat_history"; turns: ChatTurn[]; busy: boolean }
  | { type: "chat_status"; busy: boolean }
  | { type: "tunnel"; status: TunnelStatus }
  | { type: "links"; links: SessionLink[] }
  /** Something kept outside the session stream changed: read it again. Carries no content. */
  | { type: "changed"; what: "alerts" | "rooms" | "outside" | "tells" | "webcode" | "webchats" }
  | { type: "workspace"; info: WorkspaceInfo }
  | { type: "fs"; listing: FsListing; reqId?: string }
  | { type: "refine"; result: RefinedPrompt; reqId?: string }
  | { type: "worklog"; entries: WorkLogEntry[]; reqId?: string }
  | { type: "worklog_entry"; entry: WorkLogEntry; reqId?: string }
  | { type: "products"; products: Product[]; weeks: number[]; scannedAt: number; reqId?: string }
  | { type: "product"; product: Product; reqId?: string }
  | { type: "playbook"; entries: PlaybookEntry[]; reqId?: string }
  | { type: "playbook_entry"; entry: PlaybookEntry; reqId?: string }
  | { type: "playbook_draft"; draft: PlaybookInput; reqId?: string }
  | ({ type: "error"; message: string; reqId?: string; overlaps?: FolderOverlap[] } & Partial<Omit<ErrorInfo, "error">>);

/** How a caller may retry: not at all, after a wait, or after fixing what `fix` says. */
export type ErrorRetry = "no" | "after_ms" | "after_fix";

/**
 * Error contract (docs/errors.md). HTTP bodies carry all of it; WS `error` messages carry the same
 * fields next to `message`. `error` is the human text kept for older clients; act on `code`.
 */
export interface ErrorInfo {
  error: string;
  /** Fixed English identifier; see docs/errors.md#<code>. */
  code: string;
  fix: string;
  retry: ErrorRetry;
  retryAfterMs?: number;
  /** Present on unexpected failures; the full detail is in the runner event log under this id. */
  traceId?: string;
}

export interface CompileRequest {
  language: string;
  code: string;
  stdin?: string;
  /** wall-clock limit for the run step, ms (default 5000, max 30000) */
  timeoutMs?: number;
}

export interface StepResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  ms: number;
  timedOut: boolean;
  truncated: boolean;
}

export interface CompileResponse {
  language: string;
  compile: StepResult | null;
  run: StepResult | null;
}

export interface LanguageInfo {
  id: string;
  label: string;
  extension: string;
  available: boolean;
  version: string | null;
  /** The file name the source is written to (e.g. Main.java). */
  fileName: string;
  template: string;
}

/** One folder in the folder picker. */
export interface FsEntry {
  name: string;
  path: string;
  /** Project markers found directly inside: git, claude (CLAUDE.md / .claude), node, python, flutter, unity, rust, go, dotnet, java. */
  markers: string[];
  modifiedAt: number;
  /** Runner sessions running in this folder or below it. */
  running: number;
  /** Last Claude Code activity (any Claude window, not only runner sessions) in this folder or below. */
  claudeAt: number | null;
}

/** A folder where a CLI is running now or Claude worked recently. */
export interface LiveFolder {
  path: string;
  running: number;
  claudeAt: number | null;
}

export interface FsListing {
  path: string;
  /** null at the runner root (cannot go above it). */
  parent: string | null;
  root: string;
  /** Root → path, for breadcrumbs. */
  crumbs: Array<{ name: string; path: string }>;
  markers: string[];
  entries: FsEntry[];
  truncated: boolean;
  /** Folders under the root with a running session or recent Claude activity, newest first. */
  live: LiveFolder[];
}

/** A rough instruction rewritten by the prompt model into a task an agent can execute. */
export interface RefinedPrompt {
  title: string;
  prompt: string;
  /** One-line done criterion; used as the supervisor goal. */
  goal: string;
  /** Suggested preset: one-shot (claude-print) or interactive (claude). */
  preset: "claude-print" | "claude";
  /** Assumptions or questions the user may want to check. */
  notes: string[];
  /** "brain" when a model rewrote it, "template" when no model was available. */
  source: "brain" | "template";
}

/** One finished session, kept on disk so the phone can review what was done. */
export interface WorkLogEntry {
  id: string;
  name: string;
  preset: string;
  cwd: string;
  goal: string | null;
  prompt: string | null;
  startedAt: number;
  endedAt: number;
  status: SessionStatus;
  exitCode: number | null;
  bytes: number;
  /** Last lines of output (ANSI-stripped, secrets masked). */
  tail: string[];
  git: { branch: string; insertions: number; deletions: number; files: string[] } | null;
  /** Short result summary: from the prompt model when requested, otherwise a heuristic. */
  summary: string;
  summarySource: "brain" | "heuristic";
  /** Cross-verification runs by a different AI, oldest first. */
  reviews?: CrossReview[];
  /** Set when the session ran in its own worktree. */
  worktree?: WorktreeInfo;
  /** Set when the runner stopped it (time limit). */
  stopReason?: string | null;
  /** Claude sessions: tokens and estimated cost from the session's transcript. */
  usage?: SessionUsage | null;
  /** Who ran it (git user.name of the folder, else the OS user). */
  author?: string | null;
  /** Where the code it changed is, when that is not the folder it ran in. */
  place?: CodePlace | null;
}

/** Tokens a Claude session used, with the cost at API list prices (an estimate on subscription plans). */
export interface SessionUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  models: string[];
  /** false when a model had no known price (its tokens are counted, not its cost). */
  priced: boolean;
}

/**
 * What one finished session leaves for whoever works on the project next. Stored in the project
 * itself (`.devhub/handoffs/<id>.md`) so it is shared through git.
 */
export interface Handoff {
  /** File name without `.md`. */
  id: string;
  title: string;
  author: string;
  at: number;
  /** Folder the session worked in, relative to the project that holds the records ("" = that folder). */
  folder: string;
  branch: string | null;
  /** Preset that did the work. */
  agent: string;
  /** "agent": written by the working AI itself. "auto": only what the runner could see. */
  source: "agent" | "auto";
  /** Who the work is handed to (names as in git user.name), when the writer named someone. */
  to?: string[];
  files: string[];
  done: string[];
  decisions: string[];
  failed: string[];
  /** Still open: items a later record lists under `closed` are removed when records are read together. */
  next: string[];
  cautions: string[];
  /** Open items of earlier records that this session finished, in their original wording. */
  closed: string[];
}

/** Records of one project, or of every project the runner has worked in. */
export interface HandoffProject {
  /** Absolute folder that holds `.devhub/handoffs`. */
  root: string;
  entries: Handoff[];
}

export type ReviewerId = "codex" | "claude";
export type ReviewMode = "review" | "challenge";

export interface ReviewFinding {
  severity: "P1" | "P2" | "P3";
  file: string;
  line: number | null;
  issue: string;
  fix: string;
}

export interface CrossReview {
  /** The reviewer's runner session id. */
  sessionId: string;
  reviewer: ReviewerId;
  mode: ReviewMode;
  status: "running" | "done" | "failed";
  verdict: "pass" | "fail" | "uncertain" | null;
  summary: string;
  findings: ReviewFinding[];
  startedAt: number;
  endedAt: number | null;
  /** Ready-made instruction for the original AI to fix the findings (set when verdict is fail). */
  fixPrompt?: string;
}

export type ProductStage = "idea" | "building" | "testing" | "live" | "maintain" | "archived";
export type ProductHealth = "active" | "slowing" | "dormant";

/** What the user curates about a product (kept in runner/.data/products.json). */
export interface ProductMeta {
  stage: ProductStage | null;
  note: string;
  hidden: boolean;
  pinned: boolean;
  deployUrl: string | null;
  insight: ProductInsight | null;
  ping: { at: number; ok: boolean; status: number | null; ms: number | null; error: string | null } | null;
}
export type ProductMetaPatch = Partial<Pick<ProductMeta, "stage" | "note" | "hidden" | "pinned" | "deployUrl">>;

/** The prompt model's read of a product: where it stands and what to do next. */
export interface ProductInsight {
  at: number;
  status: string;
  next: string[];
  risks: string[];
  source: "brain" | "heuristic";
}

/** One project folder under the runner root, with its activity and what needs attention. */
export interface Product {
  path: string;
  name: string;
  /** First folder under the root (App, Games, ...). */
  category: string;
  markers: string[];
  description: string;
  /** Deploy URL: the user's, or one found in package.json / README. */
  deployUrl: string | null;
  git: {
    ownRepo: boolean;
    branch: string;
    lastCommitAt: number | null;
    lastCommit: string;
    dirty: number;
    /** Commits on local branches that no remote has, limited to this folder. */
    ahead: number;
    /** Per-branch breakdown of `ahead`, largest first. */
    unpushed?: Array<{ branch: string; count: number }>;
  } | null;
  claudeAt: number | null;
  /** Commits + Claude conversations per week, oldest first, aligned with the listing's `weeks`. */
  activity: number[];
  lastActiveAt: number | null;
  health: ProductHealth;
  /** Things that need a look: "미커밋 변경 12개, 3일째" etc. */
  flags: Array<{ kind: "dirty" | "unpushed" | "down" | "failed" | "review"; text: string }>;
  work: { count: number; lastAt: number | null; lastOutcome: string | null; lastReview: string | null };
  meta: ProductMeta;
}

/** One hard-won fix in the troubleshooting dictionary (docs/playbook/<id>.md). */
export interface PlaybookInput {
  title: string;
  tags: string[];
  symptom: string;
  cause: string;
  fix: string;
  example: string;
  related: string[];
}

export interface PlaybookEntry extends PlaybookInput {
  id: string;
  updatedAt: number;
}

/**
 * Project manager AI (one per project): the direction a person wrote (`.devhub/brief.md`), the plan the
 * PM keeps (`.devhub/plan.md`), next-task proposals a person starts with one tap, and decisions taken
 * after asking two AIs (`.devhub/decisions/*.md`).
 */
export interface PmTask {
  title: string;
  status: "todo" | "doing" | "done" | "dropped";
  /** The session working on it, when the PM started one. */
  sessionId?: string | null;
}

export interface PmProposal {
  id: string;
  createdAt: number;
  status: "open" | "started" | "dismissed";
  /** Why the PM proposes it, one or two lines. */
  reason: string;
  name: string;
  goal: string;
  prompt: string;
  preset: "claude-print" | "claude" | "codex-exec";
  sessionId?: string | null;
  /** Exact commands the task needs to run (tests, a build); allowed for that session when started. */
  allow?: string[];
}

export interface PmOpinion {
  reviewer: "claude" | "codex";
  sessionId: string;
  status: "running" | "done" | "failed";
  answer: string;
}

export interface PmDecision {
  id: string;
  createdAt: number;
  question: string;
  /** What made the PM (or the person) ask. */
  why: string;
  opinions: PmOpinion[];
  status: "consulting" | "ready" | "decided" | "dismissed";
  /** The PM's reading of the opinions: choices and the one it recommends. */
  options: string[];
  recommended: number | null;
  summary: string;
  chosen: string | null;
  /** The record written when decided (relative to the project). */
  file?: string | null;
}

export interface PmProject {
  root: string;
  name: string;
  brief: string;
  tasks: PmTask[];
  proposals: PmProposal[];
  decisions: PmDecision[];
  /** The PM's latest one-line reading of where the project stands. */
  note: string | null;
  reviewing: boolean;
  lastReviewAt: number | null;
  /** Why the last review could not run (no judgment engine, an error). */
  error: string | null;
  /** The PM's own judgment-engine use for this project: calls and tokens since `since`. */
  usage?: { calls: number; inputTokens: number; outputTokens: number; costUsd?: number; since: number } | null;
  /** Team memory (`.devhub/memory.md`): proposed, confirmed and set-aside entries. */
  memory: MemoryEntry[];
  /** Ids of entries whose topic has differing live entries; a person picks one. */
  memoryConflicts: string[];
  /** Who this runner acts as (git user.name): the proposer of an entry cannot confirm it. */
  me: string;
}

export type MemoryKind = "decision" | "fact" | "rule" | "term";

/** One thing the team agreed on. It reaches the AIs only after someone other than its proposer confirms it. */
export interface MemoryEntry {
  id: string;
  kind: MemoryKind;
  state: "proposed" | "confirmed" | "rejected";
  /** Entries on the same topic that say different things are a conflict. */
  topic: string;
  text: string;
  /** Where it came from: a decision record, a handoff, a session. */
  source: string | null;
  proposedBy: string;
  proposedAt: number;
  /** Who confirmed (or rejected) it, and when. */
  confirmedBy: string | null;
  confirmedAt: number | null;
  /** After this a confirmed entry stops reaching the AIs until confirmed again. */
  reviewBy: number | null;
}

/** A signed outbound webhook delivery (`NOTIFY_HOOK_URL`); the body DevHub posts, same signing as CaCaoTalk. */
export interface HookDelivery {
  source: "devhub";
  event: string;
  delivery: string;
  at: number;
  text: string;
  project?: string | null;
}

/** "While you were away": what happened since a person last looked (`GET /runner/catchup?since=`). */
export interface Catchup {
  since: number;
  until: number;
  finished: Array<{ id: string; name: string; status: SessionStatus; author: string | null; endedAt: number; summary: string; costUsd: number | null }>;
  /** Records others left (not your own). */
  handoffs: Array<{ project: string; title: string; author: string; at: number; next: string[] }>;
  /** Team memory proposed or confirmed by others. */
  memory: Array<{ project: string; root: string; id: string; text: string; state: MemoryEntry["state"]; by: string; at: number }>;
  waiting: number;
  /** One line of counts; empty when nothing happened. */
  text: string;
}

// ---- Crew: several kinds of AI sharing one project's work ----

/** What a piece of work needs. A member lists the roles it can take. */
export type CrewRole = "code" | "test" | "review" | "research" | "plan" | "docs" | "summarize" | "triage";

/** How a member is reached: a CLI session, a local OpenAI-compatible model, a web LLM by copy and paste, or another tool over MCP. */
export type CrewKind = "cli" | "local" | "web" | "mcp";

/** Relative cost of one task: free (local, or a person pasting into a web chat), low, mid, high. */
export type CrewTier = "free" | "low" | "mid" | "high";

/** A participant's card (after A2A's agent card): who it is, what it can take, what it costs. */
export interface CrewMember {
  id: string;
  name: string;
  kind: CrewKind;
  /** Company behind the model: a review goes to a different vendor than the work it checks. */
  vendor: "anthropic" | "openai" | "google" | "local" | "other";
  /** Never picked by routing on an ordinary board (it would win on price alone): only on boards kept on this PC, or by a person. */
  localOnly?: boolean;
  roles: CrewRole[];
  tier: CrewTier;
  /** Can it change files in the project. Read-only members never get code, test or docs work. */
  writes: boolean;
  available: boolean;
  /** Why it is unavailable, or how it is reached. */
  note: string;
  /** CLI members: preset and model passed to it. Local members: endpoint and model. */
  preset?: string | null;
  model?: string | null;
  endpoint?: string | null;
}

export interface CrewNote {
  at: number;
  who: string;
  text: string;
}

export interface CrewTask {
  /** A fix: how many times this work has gone back to its author after a review or test (1 = first fix). */
  round?: number;
  id: string;
  title: string;
  role: CrewRole;
  /** The instruction the member gets (results of the tasks it depends on are added when it starts). */
  detail: string;
  /** How to tell it is done. */
  done: string;
  /** Ids of tasks that must finish first. */
  deps: string[];
  risk: "low" | "high";
  /** Exact commands a test task may run (CLI members). */
  allow?: string[];
  assignee: string | null;
  /** Why this member: the routing reason shown to people. */
  why: string;
  estUsd: number;
  status: "todo" | "running" | "paste" | "done" | "failed" | "skipped";
  /** Who actually did it (a member id, or an MCP client's name). */
  by: string | null;
  sessionId: string | null;
  result: string;
  costUsd: number | null;
  /** Progress and findings shared by whoever works on it. */
  notes: CrewNote[];
  /** Added by the rules, not by the planner (a different vendor's review of risky code). */
  auto?: boolean;
  /** A person pressed start but the folder was busy: it starts by itself when it can. */
  go?: boolean;
  startedAt?: number | null;
  endedAt?: number | null;
}

/** One project's shared work board (`.devhub/board.json`, shared through git). */
export interface CrewBoard {
  root: string;
  name: string;
  goal: string;
  createdAt: number;
  tasks: CrewTask[];
  /** Estimated cost as assigned, and if every task went to the strongest member that can take it. */
  estUsd: number;
  estTopUsd: number;
  spentUsd: number;
  /** Tasks whose dependencies are done and that wait for a person (or start on their own). */
  ready: string[];
  planning: boolean;
  error: string | null;
  /** The board's conversation: what people said and what each AI did, oldest first. */
  thread: RoomMessage[];
  /** On: work that changes files also starts by itself, and a failed review goes to a fix by itself. */
  auto: boolean;
  /** Planned and run only on this PC's models (no API, no subscription use). */
  localOnly?: boolean;
}

/** One line of a board's conversation. */
export interface RoomMessage {
  at: number;
  /** "사람", a member's name, "반장" (the planner) or "DevHub". */
  who: string;
  kind: "person" | "ai" | "system";
  text: string;
  taskId?: string | null;
  verdict?: "pass" | "fail" | null;
}

/** What a member has done per role: used to route, shown as "good at". Never a ranking. */
export interface CrewRecord {
  member: string;
  role: CrewRole;
  done: number;
  failed: number;
  avgUsd: number | null;
}

/** Ranked candidates for a task, with the reason for each. */
export interface CrewCandidate {
  member: string;
  estUsd: number;
  why: string;
}

/** The copy-and-paste packet for a web LLM. */
export interface CrewPacket {
  taskId: string;
  text: string;
}

/** Where the code really is for a folder or a session, when it is not the folder the session works in. */
export interface CodePlace {
  /** The folder the session runs in. */
  work: string;
  /** Where the code is (the same as `work` when nothing differs). */
  code: string;
  /** The git repository root, when it is above the code (a monorepo). */
  repo: string | null;
  differs: boolean;
  /** Why the code is judged to be there, one line for people. */
  why: string;
  /** A person's memo for this folder, and who wrote it. */
  memo: string | null;
  memoBy: string | null;
  /** A person confirmed `code`. */
  confirmed: boolean;
  /** Folders with code below, when it is split across several. */
  candidates: string[];
}

// ---- Change reports, scratch snapshots, control, shared skills, friction radar (2026-12-12) ----

/** A snapshot of changed files pinned as a commit on a hidden ref (refs/devhub/snapshots/<id>). */
export interface SnapshotInfo {
  id: string;
  ref: string;
  commit: string;
  base: string;
  message: string;
  author: string;
  at: number;
  paths: string[];
}

export interface RepoChange {
  path: string;
  status: "added" | "modified" | "deleted" | "renamed" | "untracked";
}

export type ReportVerdict = "approve" | "reject" | "comment" | "ack";
export type ReportStatus = "open" | "approved" | "rejected" | "committed" | "superseded";
export type ReportRisk = "low" | "mid" | "high";

export interface ReportReview {
  by: string;
  /** "person" counts toward approvals; an AI (through MCP) can comment or acknowledge only. */
  kind: "person" | "ai";
  verdict: ReportVerdict;
  note: string;
  at: number;
  /** The snapshot commit the reviewer read. */
  commit: string;
}

export interface ReportFileExplain {
  path: string;
  status: string;
  insertions: number;
  deletions: number;
  /** What changed in this file, one or two sentences. */
  what: string;
  /** Why (from the goal, the session and the diff). */
  why: string;
  /** Capture images of this file's hunks: file names under captures/. */
  captures: string[];
  binary: boolean;
}

export interface ReportFinding {
  level: ReportRisk;
  kind: "secret" | "dangling" | "protected" | "big-delete" | "no-tests" | "overlap" | "memory" | "ai";
  text: string;
  file?: string;
  /** Blocks the commit while it stands (policy). */
  blocks?: boolean;
}

export interface ReportCrossCheck {
  /** Names the change defines or removes, and where else in the repository they are used. */
  symbols: Array<{ name: string; change: "added" | "removed" | "changed"; usedIn: string[] }>;
  /** Tests that mention a changed file, worth running. */
  tests: string[];
  /** People who changed these files most (git log), besides the author: good reviewers. */
  reviewers: Array<{ name: string; commits: number }>;
  /** Shared skills whose description matches the change. */
  skills: string[];
  /** Other open reports of the same repository touching the same files. */
  overlaps: Array<{ report: string; files: string[] }>;
}

export interface ChangeReport {
  id: string;
  /** Screenshots of the running app attached by a preview (files in the report folder's preview/). */
  previews?: PreviewShot[];
  root: string;
  title: string;
  author: string;
  createdAt: number;
  source: { kind: "human" | "session" | "ai"; sessionId?: string | null; sessionName?: string | null; goal?: string | null; note?: string | null };
  snapshot: { id: string; ref: string; commit: string; base: string };
  branch: string;
  files: ReportFileExplain[];
  insertions: number;
  deletions: number;
  summary: string;
  commitMessage: string;
  explainedBy: "brain" | "heuristic";
  risk: ReportRisk;
  findings: ReportFinding[];
  crossCheck: ReportCrossCheck;
  requiredApprovals: number;
  reviews: ReportReview[];
  status: ReportStatus;
  committed: { sha: string; at: number; by: string } | null;
  supersededBy: string | null;
  /** For a report an AI wrote: the person answerable for that AI work (who runs it). */
  owner?: string | null;
  /** Set when read: whether the files on disk still match the snapshot. */
  freshness?: { fresh: boolean; changed: string[]; baseMoved: string[]; at: number } | null;
}

export interface ReportLogEntry {
  at: number;
  report: string;
  event: "created" | "review" | "committed" | "superseded" | "saved";
  by: string;
  verdict?: ReportVerdict;
  note?: string;
  commit?: string;
}

export interface GovernancePolicyInfo {
  requiredApprovals: number;
  protectedPaths: string[];
  protectedApprovals: number;
  autoReport: boolean;
  blockSecrets: boolean;
  blockDanglingRefs: boolean;
  /** Off for teams: the person who runs an AI may not be the one who agrees to that AI's change. */
  aiOwnerCanApprove: boolean;
}

export interface ControlOverview {
  frozen: boolean;
  frozenAt: number | null;
  frozenBy: string | null;
  reason: string | null;
  dailyBudgetUsd: number | null;
  todayCostUsd: number;
  sessions: { running: number; waiting: number; error: number; queued: number };
  reports: Array<{ root: string; name: string; open: number; approved: number; risky: number; stale: number }>;
  skillsPending: number;
  radarTop: RadarItem[];
  /** What needs a person now, most urgent first. */
  actions: Array<{ level: ReportRisk; text: string; target?: string }>;
}

export interface SkillVersion {
  v: number;
  by: string;
  byKind: "person" | "ai";
  at: number;
  note: string;
  state: "proposed" | "approved" | "rejected";
  decidedBy: string | null;
  decidedAt: number | null;
  hash: string;
}

export interface SharedSkill {
  name: string;
  description: string;
  /** Approved version installed in .claude/skills (null = none approved yet). */
  current: number | null;
  versions: SkillVersion[];
  /** Installed for Claude Code in the project (.claude/skills/<name>/SKILL.md matches current). */
  installed: boolean;
}

export interface SkillLogEntry {
  at: number;
  skill: string;
  v: number;
  event: "proposed" | "approved" | "rejected" | "installed" | "imported" | "exported";
  by: string;
  note?: string;
}

export interface RadarItem {
  id: string;
  /** Normalized signature (numbers, paths, ids removed). */
  signature: string;
  title: string;
  /** Times seen, at most RADAR_CAP per session (one loud session does not make a pattern). */
  count: number;
  rawCount: number;
  sessions: number;
  firstAt: number;
  lastAt: number;
  /** Share of the busiest day; over 0.6 means it was one bad day, not a habit. */
  peakShare: number;
  sources: Array<"event" | "failed" | "review">;
  evidence: Array<{ at: number; session: string | null; text: string }>;
  folders: string[];
}

// ---- Token & usage management, project knowledge, minutes, preview, patrol (2026-12-12 b) ----

export interface UsageBucket {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** API list-price equivalent (on a subscription plan this is a yardstick, not a bill). */
  costUsd: number;
  messages: number;
}

export interface UsageLimits {
  /** Cost-equivalent the plan allows per rolling 5 hours / per week (calibrated from the plan's %). */
  windowUsd: number | null;
  weekUsd: number | null;
  /** Weekly reset: weekday 0-6 (Sunday 0) and hour, local time. null = rolling 7 days. */
  weekResetDay: number | null;
  weekResetHour: number;
  /** Per project per month (root path → USD). */
  projectMonthUsd: Record<string, number>;
  /** Freeze the runner when the week reaches 100%. */
  freezeAtLimit: boolean;
  /** Saver mode: the runner's own AI writing (report explanations, minutes, wiki) falls back to rules. */
  saver: boolean;
}

export interface UsageReport {
  at: number;
  scanning: boolean;
  scannedFiles: number;
  window: UsageBucket & { since: number; percent: number | null };
  week: UsageBucket & { since: number; percent: number | null; projectedPercent: number | null; resetsAt: number | null };
  today: UsageBucket;
  month: UsageBucket;
  days: Array<{ day: string } & UsageBucket>;
  byProject: Array<{ root: string; name: string; month: UsageBucket; week: UsageBucket; budgetUsd: number | null }>;
  byModel: Array<{ model: string } & UsageBucket>;
  bySource: Array<{ source: "claude" | "codex" | "devhub"; week: UsageBucket }>;
  topSessions: Array<{ id: string; project: string; model: string; lastAt: number; costUsd: number; tokens: number }>;
  skills: Array<{ name: string; uses: number; lastAt: number; projects: string[] }>;
  /** Share of prompt tokens served from cache this week (0..1). */
  cacheRatio: number;
  tips: Array<{ level: "high" | "mid" | "low"; text: string }>;
  limits: UsageLimits;
}

export type KnowledgeKind = "readme" | "doc" | "handoff" | "decision" | "memory" | "report" | "minutes" | "commit" | "worklog" | "skill" | "playbook" | "wiki" | "research";

export interface KnowledgeChunk {
  id: string;
  kind: KnowledgeKind;
  /** File or reference it came from (relative to the project, or "git" / "worklog"). */
  ref: string;
  title: string;
  text: string;
  at: number;
}

export interface KnowledgeHit extends KnowledgeChunk {
  score: number;
}

export interface KnowledgeStatus {
  root: string;
  name: string;
  chunks: number;
  byKind: Record<string, number>;
  indexedAt: number | null;
  wikiAt: number | null;
  wikiBy: "brain" | "heuristic" | null;
  /** Commits since the wiki was written. */
  commitsSinceWiki: number;
}

export interface MeetingMinutes {
  id: string;
  root: string;
  title: string;
  at: number;
  source: { kind: "debate" | "crew" | "text"; ref: string | null };
  participants: Array<{ name: string; kind: "person" | "ai" }>;
  agenda: string[];
  discussion: Array<{ point: string; who: string[] }>;
  decisions: string[];
  actions: Array<{ text: string; owner: string | null; due: string | null; done: boolean }>;
  questions: string[];
  writtenBy: "brain" | "heuristic";
  /** Ids of team-memory proposals made from the decisions. */
  memoryProposals: string[];
}

export interface PreviewShot {
  name: string;
  width: number;
  height: number;
  file: string;
}

export interface PreviewRun {
  id: string;
  root: string;
  cwd: string;
  state: "starting" | "ready" | "shot" | "failed" | "stopped";
  sessionId: string | null;
  command: string | null;
  url: string | null;
  reportId: string | null;
  shots: PreviewShot[];
  startedAt: number;
  error: string | null;
}

export interface PatrolNote {
  id: string;
  at: number;
  level: "high" | "mid" | "low";
  text: string;
  /** One-tap action the dashboard can offer. */
  action?: { kind: "commit-report" | "open-report" | "make-minutes" | "refresh-knowledge" | "calibrate" | "resume" | "saver"; root?: string; ref?: string } | null;
}

// ---- Alerts that must arrive, morning inbox, AI scorecard (2026-12-12 c) ----

/** 웹 대화 (runner/src/webchats.ts): one turn of a conversation had in a web AI. */
export interface WebChatTurn {
  role: "user" | "assistant";
  text: string;
  at?: number;
}
export interface WebChat {
  id: string;
  /** claude.ai, ChatGPT, 붙여 넣기 or 커넥터. */
  source: string;
  /** The web AI that saved it through the connector, or who pasted it. */
  by: string | null;
  title: string;
  firstPrompt: string;
  lastPrompt: string;
  startedAt: number;
  updatedAt: number;
  turns: number;
  chars: number;
  summary: string | null;
  /** Projects it was linked to: their AIs may read it. */
  projects: string[];
  /** Where it went into the library as knowledge. */
  knowledge: Array<{ root: string; item: string; visibility: string; at: number }>;
}

/** 웹 AI에게 연 코드 (runner/src/webcode.ts). */
export interface WebCodeOpen {
  root: string;
  /** A web AI may also propose changes; without it, only read. */
  edit: boolean;
  at: number;
}
/** One change a web AI proposes: a piece replaced (old → new), a whole file (content), or a file removed. */
export interface WebChange {
  path: string;
  old?: string;
  new?: string;
  content?: string;
  remove?: boolean;
}
export interface WebProposal {
  id: string;
  root: string;
  who: string;
  title: string;
  why: string;
  at: number;
  state: "waiting" | "applied" | "declined";
  files: Array<{ path: string; kind: "new" | "change" | "remove"; added: number; removed: number; diff: string }>;
  /** Why it was sent back. */
  note: string | null;
  report: string | null;
  by: string | null;
  decidedAt?: number;
  /** The project's check, run after it was applied (runner/src/webcheck.ts). */
  check?: WebCheck | null;
}
/** A project's own test command, run after a web AI's change went in. */
export interface WebCheck {
  command: string | null;
  state: "running" | "passed" | "failed" | "timeout" | "skipped";
  note: string | null;
  tail: string;
  startedAt: number;
  endedAt: number | null;
  /** In a monorepo, each changed package's own check ("" is the project's root). */
  parts?: WebCheckPart[];
}
export interface WebCheckPart {
  dir: string;
  command: string;
  state: "waiting" | "running" | "passed" | "failed" | "timeout";
  note: string | null;
  tail: string;
}
export interface WebSeen {
  who: string;
  what: string;
  at: number;
}

/** One AI a message to everyone was meant for (runner/src/tellall.ts). */
export interface TellTo {
  session: string | null;
  name: string;
  agent: "claude" | "codex";
  cwd: string;
  /** held: waits until it can be typed in. sent: typed in, no reply yet. missed: never reached it. */
  state: "held" | "sent" | "answered" | "ended" | "missed";
  why: string | null;
  answer: string | null;
  at: number;
  /** Opened for this message, from a conversation in a plain terminal. */
  fresh?: boolean;
}

/** One message a person sent to every AI at once, or an AI to other sessions. */
export interface TellAll {
  id: string;
  at: number;
  by: string;
  text: string;
  interrupt: boolean;
  to: TellTo[];
  /** An AI said it to other sessions (devhub_tell), not a person to all: `by` names that AI. */
  ai?: boolean;
}

/** Who such a message would reach now. */
export interface TellReach {
  now: number;
  asking: number;
  oneShot: number;
  terminalWaiting: number;
  terminalWorking: number;
}

/** A conversation open in a person's own terminal, not started through DevHub (runner/src/outside.ts). */
export interface OutsideSession {
  agent: "claude" | "codex";
  /** The CLI's own conversation id, as taking over uses it. */
  id: string;
  name: string;
  cwd: string;
  state: "working" | "waiting";
  /** Since when it has been in that state. */
  since: number;
  asked: string | null;
  said: string | null;
}

export interface AlertRecord {
  id: string;
  key: string;
  level: "high" | "mid";
  text: string;
  at: number;
  /** Per channel, last attempt. Empty when no messenger is set up: the dashboard is then the only place it shows. */
  sends: Array<{ channel: string; ok: boolean; error?: string; at: number }>;
  resent: number;
  ackedAt: number | null;
  ackedBy: string | null;
}

/** Duet ("맡겨 두기"): a goal handed over to run on its own, stopping only where a person should decide. */
export interface DuetErrand {
  id: string;
  root: string;
  project: string;
  goal: string;
  by: string;
  startedAt: number;
  endedAt: number | null;
  state: "planning" | "running" | "waiting" | "done" | "stopped";
  budgetUsd: number | null;
  spentUsd: number;
  confirmPlan: boolean;
  /** Planned and run only on this PC's models: no API charges, no subscription use. */
  localOnly?: boolean;
  tasks: { total: number; done: number; running: number; failed: number };
  /** The change report made from what the errand left, once someone asked for it. */
  reportId?: string;
  log: Array<{ at: number; text: string }>;
  /** Task outcomes already logged (internal). */
  seen: string[];
}

/** A moment a person should decide. "blocks" ones stop their errand until decided; the others let it go on. */
export interface DuetCheckpoint {
  id: string;
  key: string;
  errandId: string;
  root: string;
  project: string;
  kind: "plan" | "danger" | "question" | "budget" | "stuck" | "review" | "done";
  title: string;
  detail: string;
  at: number;
  blocks: boolean;
  sessionId?: string;
  reportId?: string;
  resolvedAt: number | null;
  resolvedBy: string | null;
  resolution: string | null;
}

export interface DuetAway {
  since: number;
  by: string;
}

export interface DuetState {
  /** This PC's model server when one answers (GET /duet only). */
  local?: { endpoint: string; model: string } | null;
  away: DuetAway | null;
  errands: DuetErrand[];
  checkpoints: DuetCheckpoint[];
}

/** A person on the project's team (`.devhub/team.json`, shared through git). */
export interface TeamMember {
  id: string;
  name: string;
  /** Names that count as this person in git and reports (git user.name, nicknames). */
  aliases: string[];
  role: string;
  skills: string[];
  /** What they will work on, in their words or the lead's. */
  focus: string;
  hoursPerWeek: number | null;
  buddy: string | null;
  joinedAt: number;
  addedBy: string;
  /** Steps only the person can confirm: id → when (or null). */
  manual: Record<string, number | null>;
}

/** 팀 지금: one person's recent work, read from git and .devhub (runner/src/pulse.ts). */
export interface PulseBranch {
  name: string;
  /** Only known as a remote-tracking branch (someone else's PC pushed it). */
  remote: boolean;
  /** Commits not yet in the base branch (touching this project). */
  ahead: number;
  lastAt: number;
  lastSubject: string;
  areas: string[];
  files: number;
}

export interface PulseMember {
  /** Team list id; null for a git author who is not on the list. */
  id: string | null;
  name: string;
  commits: number;
  lastAt: number | null;
  lastSubject: string | null;
  areas: string[];
  branches: PulseBranch[];
  /** Titles of change reports waiting for agreement. */
  waiting: string[];
  /** Open handoffs addressed to the person. */
  handed: string[];
}

export interface PulseOverlap {
  level: "file" | "folder";
  areas: string[];
  files: string[];
  /** Files git could not merge by itself when the two branches were tried together; null when it could not be tried. */
  conflicts: string[] | null;
  who: Array<{ name: string; branch: string }>;
}

export interface TeamPulse {
  root: string;
  at: number;
  base: string | null;
  days: number;
  fetchedAt: number | null;
  members: PulseMember[];
  overlaps: PulseOverlap[];
}

/** A folder of the project and who knows it best (from the commit history). */
export interface TeamArea {
  field: string;
  module: string;
  owner: string | null;
  people: string[];
  commits: number;
  lines: number;
  last: number | null;
  withAi: number;
  /** Fits the person the map is for (role, skills, focus). */
  match: boolean;
  files: string[];
}

/** What a person who joins gets on day one, put together by the control AI from DevHub's records. */
export interface OnboardingPack {
  root: string;
  project: string;
  member: TeamMember;
  builtAt: number;
  by: "ai" | "heuristic";
  buddy: string | null;
  progress: {
    goal: string | null;
    tasks: Array<{ title: string; status: string; who: string | null }>;
    errands: Array<{ goal: string; state: string; done: number; total: number }>;
    waiting: string[];
    inbox: number;
    running: Array<{ name: string; goal: string | null; state: string }>;
    recentReports: Array<{ title: string; author: string; status: string; at: number }>;
  };
  history: {
    since: number | null;
    commits: number;
    people: string[];
    aiShare: number;
    chapters: Array<{ title: string; from: number; to: number; text: string }>;
    decisions: string[];
    openHandoffs: Array<{ title: string; author: string; at: number; forMe: boolean }>;
  };
  areas: TeamArea[];
  rules: string[];
  firstTasks: Array<{ kind: "review" | "task" | "read"; title: string; why: string; ref: string }>;
  checklist: Array<{ id: string; label: string; done: number | null; manual: boolean }>;
  /** The written guide (markdown). */
  guide: string;
}

export interface InboxItem {
  root: string;
  project: string;
  report: ChangeReport;
  /** Why it is in this lane: one person can clear "quick" ones together; "look" ones need opening. */
  lane: "quick" | "look" | "commit" | "fix";
  reason: string;
  /** Team members who know the folders it touches (not its author): who should read it. */
  reviewers?: string[];
}

export interface ScoreRow {
  author: string;
  kind: "ai" | "person";
  reports: number;
  approvedFirstTime: number;
  rejected: number;
  rebuilt: number;
  committed: number;
  /** Committed reports whose commit was later reverted. */
  reverted: number;
  /** Median minutes from report to commit. */
  medianToCommitMin: number | null;
  lastAt: number;
}

// ---- Project story, contribution tree, purpose research (2026-12-12 d) ----

/** One person's (or AI's) share of a tree node. "withAi": commits a person made with an AI co-author. */
export interface StoryShare {
  who: string;
  kind: "person" | "ai";
  commits: number;
  added: number;
  removed: number;
  withAi: number;
}

export interface StoryNode {
  id: string;
  /** root: the person or project; field: 관련 분야; project; module: a folder; file. */
  kind: "root" | "field" | "project" | "module" | "file";
  label: string;
  /** All work under this node, and the chosen person's part of it. */
  commits: number;
  lines: number;
  mine: { commits: number; lines: number; withAi: number };
  shares: StoryShare[];
  first: number | null;
  last: number | null;
  /** Representative commits (subject, short sha) for this node, the person's first. */
  highlights: Array<{ sha: string; subject: string; who: string; at: number }>;
  children: StoryNode[];
}

export interface StoryChapter {
  title: string;
  from: number;
  to: number;
  fields: string[];
  text: string;
  /** Short shas and other refs the text rests on. */
  refs: string[];
  people: string[];
}

export interface StoryCollab {
  a: string;
  b: string;
  /** reviewed: b agreed to or commented on a's report; coauthored: same commit; handoff: a left work b took over; same-module: both changed the same folder. */
  how: "reviewed" | "coauthored" | "handoff" | "same-module";
  count: number;
}

export interface StoryReport {
  scope: "project" | "all";
  roots: string[];
  person: string;
  /** Names and AI labels that count as the person (git user.name in each repo, plus aliases given). */
  aliases: string[];
  people: Array<{ who: string; kind: "person" | "ai"; commits: number; lines: number }>;
  tree: StoryNode;
  chapters: StoryChapter[];
  collabs: StoryCollab[];
  summary: {
    commits: number;
    mineCommits: number;
    mineLines: number;
    withAi: number;
    reportsWritten: number;
    reviewsGiven: number;
    decisions: number;
    first: number | null;
    last: number | null;
    topFields: Array<{ field: string; share: number; lines: number }>;
  };
  storyBy: "brain" | "heuristic";
  builtAt: number;
}

export type ResearchKind = "local" | "similar" | "tech" | "paper" | "risk" | "users" | "concept";

export interface ResearchQuestion {
  id: string;
  text: string;
  kind: ResearchKind;
  why: string;
  queries: string[];
}

export interface ResearchSource {
  n: number;
  url: string;
  title: string;
  /** Where it came from: openalex, arxiv, github, hn, wikipedia, npm, web (AI web search), project, other-project. */
  origin: string;
  snippet: string;
  at: number | null;
  /** e.g. citations, stars, points. */
  weight: number | null;
  score: number;
  questions: string[];
  /** Set on a re-run: not in the previous run. */
  isNew?: boolean;
}

export interface ResearchClaim {
  text: string;
  cites: number[];
  /** Checked after writing: every cite exists and shares words with the claim. */
  check: "ok" | "weak" | "none";
}

export interface ResearchAnswer {
  question: string;
  claims: ResearchClaim[];
  confidence: "high" | "mid" | "low";
  gaps: string[];
}

export interface ResearchRun {
  id: string;
  purpose: string;
  root: string | null;
  depth: "quick" | "deep";
  state: "running" | "done" | "error";
  step: string;
  progress: number;
  startedAt: number;
  endedAt: number | null;
  by: "brain" | "heuristic";
  questions: ResearchQuestion[];
  sources: ResearchSource[];
  answers: ResearchAnswer[];
  summary: string;
  contradictions: string[];
  nextActions: string[];
  assumptions: string[];
  /** Origins that failed (network, limit), so a thin result is not mistaken for "nothing exists". */
  failures: Array<{ origin: string; error: string }>;
  previous: string | null;
  error?: string | null;
}
