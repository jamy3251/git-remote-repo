import { EventEmitter } from "node:events";
import { createHash, randomUUID } from "node:crypto";
import type { AgentState, Policy, SessionInfo, StateSignal, Suggestion, SupervisorConfig, SupervisorEvent } from "../protocol.js";
import type { SessionManager } from "../sessions.js";
import type { Brain, BrainDecision } from "./brain.js";
import { detectPrompt, heuristicSuggestion, isSafeAutoInput, judgeHeuristically, screenPermission, type Judgment } from "./heuristics.js";
import { answersPermission, nextHookPhase, type HookPhase, type HookSignal } from "../hooks.js";
import { redactSecrets } from "../security.js";
import { displayName } from "../notify.js";
import { JUDGE_PROMPT_HASH } from "./brain.js";
import type { DecisionLog } from "./decisions.js";
import { addAllowRule, autoAllowed, codexAutoAllowed, ruleToolFor, loadPermissionRules, proposeRule, sharedSettingsFile, type AllowVerdict } from "./allowlist.js";
import path from "node:path";

export interface SupervisorOptions {
  enabled: boolean;
  defaultPolicy: Policy;
  intervalMs: number;
  notify?: ((text: string) => Promise<void>) | null;
  /** Minimum gap between two brain calls for the same session. */
  brainCooldownMs?: number;
  /** Bucket width for the activity sparkline. */
  activityBucketMs?: number;
  /** Decision records for metrics and eval:supervisor. Off when null (tests, demo). */
  decisions?: DecisionLog | null;
  runnerVersion?: string;
  /** Whether sessions get Claude Code hooks at all (RUNNER_HOOKS). Shown in the config. */
  hooksEnabled?: boolean;
  /** Where the search for a project's `.claude/settings.json` stops going up. */
  cwdRoot?: string | null;
  /** The PM brief of the project a folder belongs to, or null (no PM there). */
  briefFor?: (cwd: string) => string | null;
}

/** A hook says "working" but the screen has shown a prompt and stayed silent this long: trust the screen. */
const HOOK_QUIET_FALLBACK_MS = 60_000;
const SEEN_HOOK_IDS = 500;

interface Track {
  judgedHash: string | null;
  judgedAt: number;
  lastNotifyAt: number;
  activity: number[];
  bucketStart: number;
  bytesSeen: number;
  /** When the current wait for input began; null while not waiting. */
  waitingSince: number | null;
  /** What Claude Code hooks last reported; null for sessions without hooks (state comes from output). */
  hook: HookPhase | null;
  seenHookIds: string[];
  /** Where the judgment being applied came from (for the decision record). */
  signal: StateSignal;
}

export interface UsageTotals {
  brainCalls: number;
  brainErrors: number;
  inputTokens: number;
  outputTokens: number;
}

const ACTIVITY_BUCKETS = 60;

/** Compact the output tail for an LLM: dedupe consecutive repeats, drop box-drawing noise, cap size. */
export function compactTail(lines: string[], maxChars = 2400): string[] {
  const out: string[] = [];
  let prev = "";
  let repeats = 0;
  for (const raw of lines) {
    const line = raw.replace(/[─│╭╮╰╯┌┐└┘├┤┬┴┼═║╔╗╚╝]+/g, " ").replace(/\s{3,}/g, "  ").trim();
    if (!line) continue;
    if (line === prev) {
      repeats += 1;
      continue;
    }
    if (repeats > 0) out.push(`(같은 줄 ${repeats}회 반복)`);
    repeats = 0;
    prev = line;
    out.push(line.length > 300 ? `${line.slice(0, 300)}…` : line);
  }
  if (repeats > 0) out.push(`(같은 줄 ${repeats}회 반복)`);
  let total = 0;
  const kept: string[] = [];
  for (let i = out.length - 1; i >= 0; i--) {
    total += out[i].length + 1;
    if (total > maxChars) break;
    kept.unshift(out[i]);
  }
  return kept.map(redactSecrets);
}

export class Supervisor extends EventEmitter {
  private timer: NodeJS.Timeout | null = null;
  private tracks = new Map<string, Track>();
  private events: SupervisorEvent[] = [];
  private nextEventId = 1;
  private enabled: boolean;
  private defaultPolicy: Policy;
  private inflight = new Set<string>();
  usage: UsageTotals = { brainCalls: 0, brainErrors: 0, inputTokens: 0, outputTokens: 0 };
  /** Hook calls accepted and refused (unknown session, bad secret, malformed, duplicate). */
  hookCounts = { received: 0, rejected: 0 };

  constructor(
    private sessions: SessionManager,
    private brain: Brain,
    private opts: SupervisorOptions,
  ) {
    super();
    this.enabled = opts.enabled;
    this.defaultPolicy = opts.defaultPolicy;
    sessions.on("removed", (id: string) => this.tracks.delete(id));
    // Any answer typed into a permission prompt (person, chat or the supervisor itself) ends that wait
    // now; the tool's PostToolUse hook only arrives when the tool has finished.
    sessions.on("input", (id: string, data: string) => {
      const t = this.tracks.get(id);
      if (t?.hook?.kind !== "permission" || !answersPermission(data)) return;
      t.hook = { ...t.hook, kind: "working", state: "working", reason: "작업 중", danger: false, dangerReason: null, ts: Date.now() };
      void this.evaluate(id);
    });
  }

  /**
   * One Claude Code hook call for a session (already authenticated by the server). Hooks only move
   * the state; nothing here answers a prompt. Returns "duplicate" when this call id was seen before.
   */
  hookSignal(id: string, sig: HookSignal, now = Date.now()): "ok" | "duplicate" {
    const s = this.sessions.get(id);
    if (!s) return "ok";
    const t = this.track(s, now);
    if (t.seenHookIds.includes(sig.id)) return "duplicate";
    t.seenHookIds.push(sig.id);
    if (t.seenHookIds.length > SEEN_HOOK_IDS) t.seenHookIds.splice(0, t.seenHookIds.length - SEEN_HOOK_IDS);
    this.hookCounts.received += 1;
    if (sig.claudeSessionId && sig.claudeSessionId !== s.claudeSessionId) this.sessions.patch(id, { claudeSessionId: sig.claudeSessionId });
    const next = nextHookPhase(t.hook, sig);
    if (next) {
      t.hook = next;
      void this.evaluate(id, now);
    }
    return "ok";
  }

  /** What the hooks last said about a session; null when it has none (links between conversations ask). */
  /** A turn that ended in an error sends no Stop hook: its record said so instead. */
  turnFailed(id: string, reason: string, at: number): void {
    const t = this.tracks.get(id);
    if (t?.hook?.kind !== "working" || at < t.hook.ts) return;
    t.hook = { ...t.hook, kind: "turn_end", state: "waiting_input", reason, ts: at };
    this.log("error", id, "system", reason);
    void this.evaluate(id);
  }

  hookKind(id: string): HookPhase["kind"] | null {
    return this.tracks.get(id)?.hook?.kind ?? null;
  }

  hookRejected(): void {
    this.hookCounts.rejected += 1;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.opts.intervalMs);
    this.timer.unref?.();
    this.log("info", null, "system", `슈퍼바이저 시작 (판단 엔진: ${this.brain.kind}${this.brain.model ? ` / ${this.brain.model}` : ""})`);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  config(): SupervisorConfig {
    return {
      enabled: this.enabled,
      defaultPolicy: this.defaultPolicy,
      brain: this.brain.kind,
      brainModel: this.brain.model,
      notifyWebhook: Boolean(this.opts.notify),
      usage: { ...this.usage },
      ...(this.opts.decisions ? { metrics: this.opts.decisions.metrics() } : {}),
      hooks: { enabled: this.opts.hooksEnabled ?? false, ...this.hookCounts },
    };
  }

  setConfig(patch: { enabled?: boolean; defaultPolicy?: Policy }, actor: SupervisorEvent["actor"]): SupervisorConfig {
    if (patch.enabled !== undefined && patch.enabled !== this.enabled) {
      this.enabled = patch.enabled;
      this.log("action", null, actor, patch.enabled ? "슈퍼바이저 켬" : "슈퍼바이저 끔");
    }
    if (patch.defaultPolicy && patch.defaultPolicy !== this.defaultPolicy) {
      this.defaultPolicy = patch.defaultPolicy;
      this.log("action", null, actor, `기본 정책 → ${patch.defaultPolicy}`);
    }
    this.emit("config", this.config());
    return this.config();
  }

  recentEvents(limit = 200): SupervisorEvent[] {
    return this.events.slice(-Math.max(1, Math.min(limit, 1000)));
  }

  activity(id: string): number[] {
    return [...(this.tracks.get(id)?.activity ?? [])];
  }

  log(level: SupervisorEvent["level"], sessionId: string | null, actor: SupervisorEvent["actor"], message: string): SupervisorEvent {
    const event: SupervisorEvent = { id: this.nextEventId++, ts: Date.now(), sessionId, level, message: message.slice(0, 500), actor };
    this.events.push(event);
    if (this.events.length > 1000) this.events.splice(0, this.events.length - 1000);
    this.emit("event", event);
    return event;
  }

  setGoal(id: string, goal: string | null, actor: SupervisorEvent["actor"]): SessionInfo | undefined {
    const s = this.sessions.patch(id, { goal: goal?.trim() || null });
    if (s) this.log("action", id, actor, goal ? `목표 설정: ${goal.slice(0, 120)}` : "목표 제거");
    this.invalidate(id);
    return s;
  }

  setPolicy(id: string, policy: Policy, actor: SupervisorEvent["actor"]): SessionInfo | undefined {
    const s = this.sessions.patch(id, { policy });
    if (s) this.log("action", id, actor, `정책 → ${policy}`);
    this.invalidate(id);
    return s;
  }

  /** Human/chat verdict on a pending suggestion. */
  decide(id: string, suggestionId: string, decision: "approve" | "dismiss" | "allow", actor: SupervisorEvent["actor"]): SessionInfo | undefined {
    const s = this.sessions.get(id);
    if (!s || !s.suggestion || s.suggestion.id !== suggestionId) return s;
    const sug = s.suggestion;
    if (decision === "allow") {
      if (!sug.allow) return s;
      try {
        const { added } = addAllowRule(sug.allow.file, sug.allow.rule);
        this.log("action", id, actor, `허용 목록에 ${added ? "추가" : "이미 있음"}: ${sug.allow.rule} (${sug.allow.file})`);
      } catch (e) {
        this.log("error", id, actor, `허용 목록에 추가하지 못했습니다: ${(e as Error).message}`);
        return s;
      }
      this.opts.decisions?.verdict(id, "approved");
      // Approve this one request too ("1" = yes once in Claude Code, "y" = yes just this once in Codex).
      this.sessions.write(id, s.agent === "codex" ? "y" : "1");
      this.invalidate(id);
      return this.sessions.patch(id, { suggestion: null });
    }
    this.opts.decisions?.verdict(id, decision === "approve" ? "approved" : "dismissed");
    if (decision === "approve" && sug.kind === "respond" && sug.input !== undefined) {
      this.sessions.write(id, sug.input);
      this.log("action", id, actor, `제안 승인 → 입력 전송: ${describeInput(sug.input)} (${sug.label})`);
    } else {
      this.log("info", id, actor, `제안 ${decision === "approve" ? "확인" : "무시"}: ${sug.label}`);
    }
    this.invalidate(id);
    return this.sessions.patch(id, { suggestion: null });
  }

  private invalidate(id: string): void {
    const t = this.tracks.get(id);
    if (t) t.judgedHash = null;
  }

  private track(s: SessionInfo, now: number): Track {
    let t = this.tracks.get(s.id);
    if (!t) {
      t = { judgedHash: null, judgedAt: 0, lastNotifyAt: 0, activity: new Array(ACTIVITY_BUCKETS).fill(0), bucketStart: now, bytesSeen: 0, waitingSince: null, hook: null, seenHookIds: [], signal: "output" };
      this.tracks.set(s.id, t);
    }
    const width = this.opts.activityBucketMs ?? 30_000;
    const elapsedBuckets = Math.floor((now - t.bucketStart) / width);
    if (elapsedBuckets > 0) {
      for (let i = 0; i < Math.min(elapsedBuckets, ACTIVITY_BUCKETS); i++) {
        t.activity.push(0);
        t.activity.shift();
      }
      t.bucketStart += elapsedBuckets * width;
    }
    const delta = Math.max(0, s.bytes - t.bytesSeen);
    t.bytesSeen = s.bytes;
    t.activity[ACTIVITY_BUCKETS - 1] += delta;
    return t;
  }

  async tick(now = Date.now()): Promise<void> {
    for (const s of this.sessions.list()) {
      const t = this.track(s, now);
      const { j, tail, signal } = this.judge(s, t, now);
      await this.apply(s, j, tail, t, now, signal);
    }
  }

  /** Judge one session now instead of at the next tick (a hook just arrived, or a prompt was answered). */
  private async evaluate(id: string, now = Date.now()): Promise<void> {
    const s = this.sessions.get(id);
    if (!s) return;
    const t = this.track(s, now);
    const { j, tail, signal } = this.judge(s, t, now);
    await this.apply(s, j, tail, t, now, signal);
  }

  /**
   * The state of a session and where it came from. Hooks win while the process runs; the output
   * tail is used for sessions without hooks, for the end of the process, and for a prompt on screen
   * that hooks did not report (the hook still says "working" but nothing has moved for a while).
   */
  private judge(s: SessionInfo, t: Track, now: number): { j: Judgment; tail: string[]; signal: StateSignal } {
    const tail = this.sessions.tail(s.id, 40);
    const h = judgeHeuristically({ tail, lastOutputAt: s.lastOutputAt, createdAt: s.createdAt, now, status: s.status, exitCode: s.exitCode, mode: s.mode, preset: s.preset });
    const phase = t.hook;
    if (!phase || s.status !== "running") return { j: h, tail, signal: "output" };
    const quietFor = now - Math.max(s.lastOutputAt ?? 0, phase.ts);
    const screenPrompt = h.state === "waiting_input" && h.prompt !== null && h.prompt.kind !== "question";
    if (phase.state !== "waiting_input" && screenPrompt && quietFor > HOOK_QUIET_FALLBACK_MS) return { j: h, tail, signal: "output" };
    let prompt: Judgment["prompt"] = null;
    if (phase.kind === "permission") {
      const seen = detectPrompt(tail);
      prompt = seen?.kind === "menu" ? seen : { kind: "menu", options: ["1. Yes", "2. No"] };
    }
    return { j: { state: phase.state, reason: phase.reason, prompt, danger: phase.danger, dangerReason: phase.dangerReason }, tail, signal: "hook" };
  }

  private async apply(s: SessionInfo, j: Judgment, tail: string[], t: Track, now: number, signal: StateSignal = "output"): Promise<void> {
    const changed = j.state !== s.state;
    t.signal = signal;
    if (signal !== s.signal) this.sessions.patch(s.id, { signal });
    if (changed) {
      this.sessions.patch(s.id, { state: j.state, stateReason: j.reason, suggestion: j.state === "waiting_input" ? s.suggestion : null });
      const level = j.state === "error" ? "error" : j.state === "waiting_input" ? "warn" : "info";
      this.log(level, s.id, "supervisor", `${stateLabel(j.state)} — ${j.reason}`);
      if (j.state !== "waiting_input") t.judgedHash = null;
      if (j.state === "waiting_input") t.waitingSince = now;
      else {
        t.waitingSince = null;
        this.opts.decisions?.flush(s.id);
      }
    } else if (j.reason !== s.stateReason) {
      this.sessions.patch(s.id, { stateReason: j.reason });
    }
    // Switched off, the supervisor still keeps each session's state current (cards, links, notices
    // read it); it only stops recording, notifying and answering.
    if (!this.enabled) return;

    if (j.state !== "waiting_input" || s.policy === "manual") {
      if (changed && j.state === "waiting_input" && s.policy === "manual") {
        // No engine runs under manual, but the wait itself is recorded so waiting time is measured.
        this.recordDecision(s, j, tail, t, now, null, false, false, { kind: "none", model: null });
        void this.notify(s, t, now, `입력 대기: ${j.reason}`);
      }
      return;
    }
    if (s.suggestion || this.inflight.has(s.id)) return;

    const hash = createHash("sha1").update(tail.slice(-15).join("\n")).digest("hex");
    if (t.judgedHash === hash) return;
    const cooldown = this.opts.brainCooldownMs ?? 30_000;
    if (now - t.judgedAt < cooldown && t.judgedHash !== null) return;
    t.judgedHash = hash;
    t.judgedAt = now;

    this.inflight.add(s.id);
    try {
      let decision: BrainDecision | null = null;
      if (this.brain.kind !== "heuristic" && !j.danger) {
        this.usage.brainCalls += 1;
        try {
          decision = await this.brain.judge({
            sessionName: s.name,
            preset: s.preset,
            cwd: s.cwd,
            goal: s.goal,
            tail: compactTail(tail),
            heuristic: j,
            brief: this.opts.briefFor?.(s.cwd) ?? null,
          });
        } catch (e) {
          this.usage.brainErrors += 1;
          this.log("error", s.id, "supervisor", `판단 엔진 오류: ${(e as Error).message.slice(0, 200)}`);
        }
      }
      const current = this.sessions.get(s.id);
      if (!current || current.state !== "waiting_input" || current.suggestion) return;

      let suggestion = decision ? fromDecision(decision, j) : heuristicSuggestion(j);
      const engine = decision ? { kind: this.brain.kind, model: this.brain.model } : { kind: "heuristic", model: null };
      // A permission Claude Code asked for through its hook: what the allowlist covers is approved once
      // ("1", not "don't ask again"); anything else waits for a person, whatever the engine proposed.
      const hookPermission = t.signal === "hook" && t.hook?.kind === "permission";
      // Without hooks, a Claude Code permission menu is read off the screen and held to the same list.
      const permission = hookPermission ? { tool: t.hook?.tool ?? null, target: t.hook?.target ?? "" } : current.agent === "claude" ? screenPermission(tail) : null;
      let allow: AllowVerdict | null = null;
      // Claude's prompt takes "1" for yes once; Codex's takes "y" (yes, just this once). Both read the project's .claude/settings.json rules.
      if (permission && !j.danger) {
        const rules = loadPermissionRules(current.cwd, this.opts.cwdRoot ?? null);
        const root = rules.files.length ? path.dirname(path.dirname(rules.files[rules.files.length - 1])) : current.cwd;
        const ask = { tool: permission.tool, target: permission.target, cwd: current.cwd, rules, root };
        allow = current.agent === "codex" ? codexAutoAllowed(ask) : autoAllowed(ask);
        if (allow.ok) suggestion = { kind: "respond", input: current.agent === "codex" ? "y" : "1", label: "허용 목록에 있는 요청 승인", rationale: allow.reason, confidence: 0.9, source: "heuristic" };
      }
      if (!suggestion) {
        this.recordDecision(current, j, tail, t, now, null, false, false, engine);
        return;
      }
      const full: Suggestion = { ...suggestion, id: randomUUID().slice(0, 8), createdAt: Date.now() };

      let wouldAuto =
        full.kind === "respond" &&
        full.input !== undefined &&
        !j.danger &&
        full.confidence >= 0.7 &&
        (full.source === "brain" || isSafeAutoInput(full.input));
      if (permission && !allow?.ok) {
        wouldAuto = false;
        if (allow) full.rationale = `${full.rationale} · 자율 승인 안 함: ${allow.reason}`;
        // A request outside the list (not one the project denies): offer the narrowest rule that covers it.
        if (allow && !allow.reason.startsWith("프로젝트 금지 목록")) {
          const file = sharedSettingsFile(current.cwd, this.opts.cwdRoot ?? null);
          const ruleTool = ruleToolFor(current.agent, permission.tool);
          const rule = ruleTool ? proposeRule(ruleTool, permission.target, path.dirname(path.dirname(file))) : null;
          if (rule) full.allow = { rule, file };
        }
      }
      const autoOk = current.policy === "auto" && wouldAuto;
      this.recordDecision(current, j, tail, t, now, suggestion, wouldAuto, autoOk, engine);
      if (autoOk) {
        this.sessions.write(s.id, full.input as string);
        this.log("action", s.id, "supervisor", `자율 응답: ${describeInput(full.input as string)} — ${full.rationale} (신뢰도 ${full.confidence.toFixed(2)})`);
        return;
      }
      this.sessions.patch(s.id, { suggestion: full });
      this.log(full.kind === "escalate" ? "warn" : "info", s.id, "supervisor", `${full.kind === "escalate" ? "사람 확인 요청" : "제안"}: ${full.label} — ${full.rationale}`);
      void this.notify(s, t, now, `${full.kind === "escalate" ? "확인 필요" : "제안"}: ${full.label}\n${full.rationale}`);
    } finally {
      this.inflight.delete(s.id);
    }
  }

  /** A person typed into a session (terminal keys arrive one at a time; the log groups them). */
  noteHumanInput(id: string, data: string): void {
    this.opts.decisions?.humanInput(id, data);
  }

  noteHumanKill(id: string): void {
    this.opts.decisions?.humanKill(id);
  }

  private recordDecision(
    s: SessionInfo,
    j: Judgment,
    tail: string[],
    t: Track,
    now: number,
    proposal: Omit<Suggestion, "id" | "createdAt"> | null,
    wouldAuto: boolean,
    autoSent: boolean,
    engine: { kind: string; model: string | null },
  ): void {
    this.opts.decisions?.record({
      session: s,
      judgment: j,
      tail,
      now,
      waitingSince: t.waitingSince,
      signal: t.signal === "hook" ? "hook" : "tail",
      hook:
        t.signal === "hook" && t.hook
          ? { claudeSessionId: s.claudeSessionId, promptId: t.hook.promptId, tool: t.hook.tool, inputHash: t.hook.inputHash }
          : null,
      engine: { ...engine, runner: this.opts.runnerVersion ?? "unknown", promptHash: engine.kind === "api" || engine.kind === "claude-cli" ? JUDGE_PROMPT_HASH : null },
      proposal,
      wouldAuto,
      autoSent,
    });
  }

  private async notify(s: SessionInfo, t: Track, now: number, text: string): Promise<void> {
    if (!this.opts.notify) return;
    if (now - t.lastNotifyAt < 60_000) return;
    t.lastNotifyAt = now;
    try {
      await this.opts.notify(redactSecrets(`[DevHub] ${displayName(s)}\n${text}`));
    } catch (e) {
      this.log("error", s.id, "system", `알림 실패: ${(e as Error).message.slice(0, 120)}`);
    }
  }
}

function fromDecision(d: BrainDecision, j: Judgment): Omit<Suggestion, "id" | "createdAt"> | null {
  if (d.action === "wait") return null;
  if (d.action === "respond" && d.input !== undefined && !j.danger) {
    return { kind: "respond", input: d.input, label: `응답 제안: ${describeInput(d.input)}`, rationale: d.rationale || d.summary, confidence: d.confidence, source: "brain" };
  }
  return {
    kind: "escalate",
    label: j.danger ? `사람 확인 필요 (${j.dangerReason})` : "사람 확인 필요",
    rationale: d.rationale || d.summary,
    confidence: d.confidence,
    source: "brain",
  };
}

export function describeInput(input: string): string {
  const shown = input.replace(/\r/g, "⏎").replace(/\n/g, "⏎").replace(/\u0003/g, "^C").replace(/\u001b/g, "Esc");
  return shown.length ? `"${shown.slice(0, 40)}"` : '""';
}

export function stateLabel(state: AgentState): string {
  return (
    {
      starting: "시작 중",
      working: "작업 중",
      waiting_input: "입력 대기",
      idle: "대기",
      error: "오류",
      done: "완료",
      killed: "종료됨",
    } as Record<AgentState, string>
  )[state];
}
