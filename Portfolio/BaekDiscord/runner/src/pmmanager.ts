import { charterBlock, readCharter } from "./charter.js";
import path from "node:path";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import type { PmDecision, PmOpinion, PmProject, PmProposal, PmTask, WorkLogEntry } from "./protocol.js";
import type { Brain } from "./supervisor/brain.js";
import { RunnerError } from "./errors.js";
import { writeJsonAtomic } from "./store/files.js";
import {
  PM_SYSTEM,
  SYNTH_SYSTEM,
  consultPrompt,
  extractConsult,
  listDecisionLines,
  mergePlan,
  newProposal,
  parseReview,
  parseSynth,
  readBrief,
  readPlan,
  reviewPrompt,
  synthPrompt,
  writeDecision,
  writePlan,
} from "./pm.js";
import { PM_AUTHOR, conflicts, memoryContext, proposeMemory, readMemory } from "./memory.js";

/** What only this PC keeps about a project's PM: proposals not yet acted on, decisions in flight. */
interface RootState {
  proposals: PmProposal[];
  decisions: PmDecision[];
  note: string | null;
  lastReviewAt: number | null;
  error: string | null;
  /** The PM's own judgment-engine calls for this project (reviews, decision summaries). */
  usage?: { calls: number; inputTokens: number; outputTokens: number; costUsd?: number; since: number };
}

/** Which project a judgment-engine call is for, so the runner's usage counter can charge it to that PM. */
export const pmScope = new AsyncLocalStorage<{ root: string }>();

export interface PmDeps {
  brain: Brain;
  /** Persisted runner-side state (`.data/pm.json`); null in tests that do not need it. */
  file: string | null;
  /** Handoff records of the project, as prompt text. */
  handoffContext: (root: string) => string;
  /** Sessions running in the project right now. */
  running: (root: string) => Array<{ name: string; goal: string | null; state: string }>;
  /** Start a read-only consultation session; returns its id, or null when that CLI is missing. */
  consult: (root: string, reviewer: "claude" | "codex", prompt: string, decisionId: string) => string | null;
  /** Something worth telling the person (messenger). */
  notify: (root: string, text: string) => void;
  /** State changed: broadcast to clients. */
  changed: (root: string) => void;
  log: (level: "info" | "action" | "warn" | "error", text: string) => void;
  /** Who this runner acts as in a project (git user.name). */
  me?: (root: string) => string;
  now?: () => number;
}

const KEEP_PROPOSALS = 20;
const KEEP_DECISIONS = 20;

/** The brief with the team's charter (charter.ts): the PM judges by what the team fixed. */
export function withCharter(root: string): string {
  const c = charterBlock(readCharter(root), { mcp: false });
  return c ? `${readBrief(root)}\n\n${c}` : readBrief(root);
}

export class PmManager {
  private state = new Map<string, RootState>();
  private reviewing = new Set<string>();
  /** A review asked for while one runs: run once more afterwards with the latest entry. */
  private again = new Map<string, WorkLogEntry | null>();

  constructor(private deps: PmDeps) {
    if (!deps.file) return;
    try {
      const raw = JSON.parse(fs.readFileSync(deps.file, "utf8")) as Record<string, RootState>;
      for (const [root, s] of Object.entries(raw)) {
        if (!s || typeof s !== "object") continue;
        // A consultation cannot survive a restart (its sessions are gone).
        const decisions = (s.decisions ?? []).map((d) => (d.status === "consulting" ? { ...d, status: "ready" as const, opinions: d.opinions.map((o) => (o.status === "running" ? { ...o, status: "failed" as const } : o)) } : d));
        this.state.set(root, { proposals: s.proposals ?? [], decisions, note: s.note ?? null, lastReviewAt: s.lastReviewAt ?? null, error: null });
      }
    } catch {
      /* nothing saved yet */
    }
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private root(root: string): RootState {
    let s = this.state.get(root);
    if (!s) {
      s = { proposals: [], decisions: [], note: null, lastReviewAt: null, error: null };
      this.state.set(root, s);
    }
    return s;
  }

  private save(root: string): void {
    const s = this.state.get(root);
    if (s) {
      s.proposals = s.proposals.slice(-KEEP_PROPOSALS);
      s.decisions = s.decisions.slice(-KEEP_DECISIONS);
    }
    if (this.deps.file) {
      try {
        writeJsonAtomic(this.deps.file, Object.fromEntries(this.state));
      } catch {
        /* still works in memory */
      }
    }
    this.deps.changed(root);
  }

  /** Remember a project (a PM was just set up there) so it is listed before any session ran in it. */
  /** Tokens of a PM call (the runner's usage counter calls this inside pmScope). */
  addUsage(root: string, inputTokens: number, outputTokens: number, costUsd = 0): void {
    const s = this.root(root);
    const u = (s.usage ??= { calls: 0, inputTokens: 0, outputTokens: 0, since: this.now() });
    u.calls += 1;
    u.inputTokens += inputTokens;
    u.outputTokens += outputTokens;
    if (costUsd > 0) u.costUsd = Math.round(((u.costUsd ?? 0) + costUsd) * 10000) / 10000;
    this.save(root);
  }

  private think(root: string, system: string, content: string): Promise<string | null> {
    return pmScope.run({ root }, () => this.deps.brain.complete(system, [{ role: "user", content }]));
  }

  register(root: string): void {
    this.root(root);
    this.save(root);
  }

  /** Projects this runner keeps PM state for whose brief still exists. */
  knownRoots(): string[] {
    return [...this.state.keys()].filter((r) => fs.existsSync(path.join(r, ".devhub", "brief.md")));
  }

  project(root: string): PmProject {
    const s = this.root(root);
    const memory = readMemory(root);
    return {
      root,
      name: path.basename(root),
      brief: readBrief(root),
      tasks: readPlan(root),
      proposals: [...s.proposals].reverse(),
      decisions: [...s.decisions].reverse(),
      note: s.note,
      reviewing: this.reviewing.has(root),
      lastReviewAt: s.lastReviewAt,
      error: s.error,
      usage: s.usage ?? null,
      memory,
      memoryConflicts: [...conflicts(memory).values()].flat(),
      me: this.deps.me?.(root) ?? "나",
    };
  }

  /**
   * Look at the project after a session ended (or when asked): update the plan, propose the next task,
   * raise a decision. One review per project at a time; one asked for meanwhile runs right after.
   */
  async review(root: string, entry: WorkLogEntry | null): Promise<void> {
    if (this.reviewing.has(root)) {
      this.again.set(root, entry ?? this.again.get(root) ?? null);
      return;
    }
    const s = this.root(root);
    if (this.deps.brain.kind === "heuristic") {
      s.error = "PM은 판단 엔진(API 키 또는 Claude Code CLI)이 있어야 생각할 수 있습니다";
      this.save(root);
      return;
    }
    this.reviewing.add(root);
    this.deps.changed(root);
    try {
      const tasks = readPlan(root);
      const prompt = reviewPrompt({
        brief: withCharter(root),
        tasks,
        decisions: listDecisionLines(root),
        handoffContext: this.deps.handoffContext(root),
        entry,
        running: this.deps.running(root),
        openProposals: s.proposals.filter((p) => p.status === "open"),
        pendingDecisions: s.decisions.filter((d) => d.status === "consulting" || d.status === "ready"),
        memory: memoryContext(readMemory(root), this.now()),
      });
      const text = await this.think(root, PM_SYSTEM, prompt);
      const r = text ? parseReview(text) : null;
      if (!r) {
        s.error = "PM 답을 읽지 못했습니다";
        return;
      }
      s.error = null;
      s.note = r.note;
      s.lastReviewAt = this.now();
      const told: string[] = [];
      if (r.next) {
        // One open proposal at a time: a new one replaces the old.
        for (const p of s.proposals) if (p.status === "open") p.status = "dismissed";
        const p = newProposal(r.next, this.now());
        s.proposals.push(p);
        told.push(`다음 작업 제안: ${p.name}${p.reason ? ` — ${p.reason}` : ""}`);
      }
      if (r.plan || r.next) this.syncPlan(root, r.plan ? mergePlan(tasks, r.plan) : undefined);
      if (r.decision && !s.decisions.some((d) => d.question === r.decision!.question && d.status !== "dismissed")) {
        s.decisions.push(this.newDecision(r.decision.question, r.decision.why));
        told.push(`정할 것: ${r.decision.question}`);
      }
      if (r.askUser) told.push(`질문: ${r.askUser}`);
      const before = new Set(readMemory(root).map((m) => m.id));
      for (const m of r.memory) {
        try {
          const e = proposeMemory(root, { ...m, source: entry ? `세션 ${entry.name}` : "PM 검토" }, PM_AUTHOR, this.now());
          if (!before.has(e.id)) told.push(`기억 제안: ${e.text}`);
        } catch {
          /* empty or unreadable: skip */
        }
      }
      this.deps.log("info", `PM 검토(${path.basename(root)}): ${r.note ?? ""}${r.next ? ` · 제안 ${r.next.name}` : ""}${r.decision ? ` · 결정 필요` : ""}`);
      if (told.length) this.deps.notify(root, told.join("\n"));
    } catch (e) {
      s.error = `PM 검토 실패: ${(e as Error).message.slice(0, 200)}`;
      this.deps.log("error", s.error);
    } finally {
      this.reviewing.delete(root);
      this.save(root);
      if (this.again.has(root)) {
        const next = this.again.get(root) ?? null;
        this.again.delete(root);
        void this.review(root, next);
      }
    }
  }

  private newDecision(question: string, why: string): PmDecision {
    return { id: randomUUID().slice(0, 8), createdAt: this.now(), question, why, opinions: [], status: "ready", options: [], recommended: null, summary: "", chosen: null, file: null };
  }

  /** The proposal to start; the caller starts the session and reports its id with `started`. */
  proposal(root: string, id: string): PmProposal {
    const p = this.root(root).proposals.find((x) => x.id === id);
    if (!p) throw new RunnerError("not_found", `제안 ${id} 없음`);
    if (p.status !== "open") throw new RunnerError("bad_request", "이미 시작했거나 넘긴 제안입니다");
    return p;
  }

  started(root: string, id: string, sessionId: string): void {
    const s = this.root(root);
    const p = this.proposal(root, id);
    p.status = "started";
    p.sessionId = sessionId;
    // The plan shows it as being worked on.
    const tasks = readPlan(root);
    const t = tasks.find((x) => x.title === p.name);
    const nextTasks: PmTask[] = t ? tasks.map((x) => (x === t ? { ...x, status: "doing", sessionId } : x)) : [...tasks, { title: p.name, status: "doing", sessionId }];
    this.syncPlan(root, nextTasks);
    this.save(root);
  }

  dismiss(root: string, id: string): void {
    this.proposal(root, id).status = "dismissed";
    this.syncPlan(root);
    this.save(root);
  }

  /** Rewrite plan.md: the tasks (as given, or as they are now), the note, and the proposals nobody started yet. */
  private syncPlan(root: string, tasks?: PmTask[]): void {
    const s = this.root(root);
    const open = s.proposals.filter((p) => p.status === "open").map((p) => ({ name: p.name, reason: p.reason }));
    try {
      writePlan(root, tasks ?? readPlan(root), s.note, this.now(), open);
    } catch {
      /* a read-only folder: the runner still has it */
    }
  }

  /** Ask both AIs (whichever is installed) about a decision, new or one the PM raised. */
  ask(root: string, input: { question?: string; why?: string; decisionId?: string }): PmDecision {
    const s = this.root(root);
    let d: PmDecision | undefined;
    if (input.decisionId) {
      d = s.decisions.find((x) => x.id === input.decisionId);
      if (!d) throw new RunnerError("not_found", `결정 ${input.decisionId} 없음`);
      if (d.status === "consulting") throw new RunnerError("busy", "이미 두 AI에게 묻는 중입니다");
      if (d.status === "decided") throw new RunnerError("bad_request", "이미 정한 결정입니다");
    } else {
      const question = (input.question ?? "").trim().slice(0, 300);
      if (!question) throw new RunnerError("bad_request", "물을 내용을 쓰세요");
      d = this.newDecision(question, (input.why ?? "").trim().slice(0, 500));
      s.decisions.push(d);
    }
    const prompt = consultPrompt(d.question, d.why, withCharter(root), readPlan(root), listDecisionLines(root));
    const opinions: PmOpinion[] = [];
    for (const reviewer of ["claude", "codex"] as const) {
      const sessionId = this.deps.consult(root, reviewer, prompt, d.id);
      if (sessionId) opinions.push({ reviewer, sessionId, status: "running", answer: "" });
    }
    if (!opinions.length) throw new RunnerError("cli_missing", "의견을 물을 AI CLI(claude 또는 codex)가 없습니다");
    d.opinions = opinions;
    d.status = "consulting";
    d.options = [];
    d.recommended = null;
    d.summary = "";
    this.deps.log("action", `두 AI에게 물음(${path.basename(root)}): ${d.question}`);
    this.save(root);
    return d;
  }

  /** A consultation session ended. When every opinion is in, the PM sums them up. */
  async consulted(decisionId: string, sessionId: string, raw: string, ok: boolean): Promise<void> {
    for (const [root, s] of this.state) {
      const d = s.decisions.find((x) => x.id === decisionId);
      if (!d) continue;
      const o = d.opinions.find((x) => x.sessionId === sessionId);
      if (!o) return;
      o.answer = extractConsult(raw);
      o.status = ok && o.answer ? "done" : "failed";
      if (d.opinions.some((x) => x.status === "running")) {
        this.save(root);
        return;
      }
      if (this.deps.brain.kind !== "heuristic" && d.opinions.some((x) => x.status === "done")) {
        try {
          const text = await this.think(root, SYNTH_SYSTEM, synthPrompt(d, withCharter(root)));
          const r = text ? parseSynth(text) : null;
          if (r) {
            d.options = r.options;
            d.recommended = r.recommended;
            d.summary = r.summary;
          }
        } catch (e) {
          this.deps.log("error", `의견 정리 실패: ${(e as Error).message.slice(0, 200)}`);
        }
      }
      d.status = "ready";
      this.deps.notify(root, `두 AI 의견이 모였습니다: ${d.question}${d.recommended !== null ? `\nPM 추천: ${d.options[d.recommended]}` : ""}`);
      this.save(root);
      return;
    }
  }

  /** The person decided: write the record, then let the PM plan with it. */
  decide(root: string, decisionId: string, chosen: string, by: string): PmDecision {
    const s = this.root(root);
    const d = s.decisions.find((x) => x.id === decisionId);
    if (!d) throw new RunnerError("not_found", `결정 ${decisionId} 없음`);
    if (d.status === "consulting") throw new RunnerError("busy", "아직 의견을 모으는 중입니다");
    if (d.status === "decided") throw new RunnerError("bad_request", "이미 정한 결정입니다");
    const text = chosen.trim().slice(0, 500);
    if (!text) throw new RunnerError("bad_request", "결정을 고르거나 쓰세요");
    d.file = writeDecision(root, d, text, by, this.now());
    d.chosen = text;
    d.status = "decided";
    // A decision is something every later session should know; the team confirms it as memory.
    try {
      proposeMemory(root, { kind: "decision", topic: d.question.slice(0, 60), text: `${d.question} → ${text}`, source: d.file ?? null }, PM_AUTHOR, this.now());
    } catch {
      /* the record is written either way */
    }
    this.deps.log("action", `결정(${path.basename(root)}): ${d.question} → ${text}`);
    this.save(root);
    void this.review(root, null);
    return d;
  }

  dropDecision(root: string, decisionId: string): void {
    const d = this.root(root).decisions.find((x) => x.id === decisionId);
    if (!d) throw new RunnerError("not_found", `결정 ${decisionId} 없음`);
    if (d.status === "decided") throw new RunnerError("bad_request", "이미 정한 결정입니다");
    d.status = "dismissed";
    this.save(root);
  }
}
