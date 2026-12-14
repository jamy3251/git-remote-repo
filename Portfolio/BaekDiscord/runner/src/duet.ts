import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { CrewBoard, DuetAway, DuetCheckpoint, DuetErrand, DuetState, InboxItem, SessionInfo } from "./protocol.js";
import { RunnerError } from "./errors.js";
import { writeJsonAtomic } from "./store/files.js";
import { redactSecrets } from "./security.js";
import { WRITE_ROLES } from "./crew.js";

/**
 * Duet ("맡겨 두기"): hand over a goal of any size and leave. The work board (crew) splits and runs it in
 * auto mode; this module watches it and stops only at the moments a person should decide:
 * a large plan before it starts, a session the supervisor will not answer (danger or a real question),
 * spend reaching the cap, work stuck after its automatic fixes, a change waiting for a person's consent,
 * and the end. Everything else goes on. While the person is away, those moments are sent as alerts that
 * are sent again until seen; when the person comes back, a digest says what happened meanwhile.
 *
 * A checkpoint stops only its own errand's branch: other errands, and tasks that do not depend on it, go on.
 */

export const TICK_MS = 20_000;
/** A plan this large asks before it starts (a small goal just goes). */
export const BIG_TASKS = 4;
export const BIG_WRITES = 2;
const KEEP_ERRANDS = 30;
const KEEP_CHECKPOINTS = 200;
const KEEP_LOG = 120;

export interface DuetDeps {
  /** `.data/duet.json`; null in tests. */
  file: string | null;
  sessions: () => SessionInfo[];
  board: (root: string) => CrewBoard | null;
  /** Split a goal into a board (async; the board shows planning, then tasks). */
  plan: (root: string, goal: string, localOnly: boolean) => Promise<void>;
  setAuto: (root: string, on: boolean) => void;
  startReady: (root: string) => void;
  inbox: () => InboxItem[];
  /** Files changed and not committed in the folder (git status), for the end-of-errand message. */
  dirty?: (root: string) => string[];
  /** Type a line into a session (an answer to its question). */
  send: (sessionId: string, text: string) => void;
  /** Kept until seen and sent again once (alerts.ts); used while the person is away. */
  alert: (key: string, level: "high" | "mid", text: string) => void;
  /** An ordinary message (the person is at the desk). */
  notify: (text: string) => void;
  changed: () => void;
  log: (level: "info" | "action" | "warn" | "error", text: string) => void;
  now?: () => number;
  noTimers?: boolean;
}

export interface StartErrand {
  root: string;
  goal: string;
  by: string;
  /** Stop and ask when the errand's spend reaches this (USD); null = no cap. */
  budgetUsd?: number | null;
  /** Ask before starting even a small plan. */
  confirmPlan?: boolean;
  /** Plan and run only on this PC's models. */
  localOnly?: boolean;
}

export type Resolve =
  | { action: "approve" }
  | { action: "reject" }
  | { action: "answer"; text: string }
  | { action: "raise"; usd: number }
  | { action: "dismiss" };

export class Duet {
  private s: DuetState = { away: null, errands: [], checkpoints: [] };
  private timer: NodeJS.Timeout | null = null;

  constructor(private d: DuetDeps) {
    if (d.file) {
      try {
        const raw = JSON.parse(fs.readFileSync(d.file, "utf8")) as Partial<DuetState>;
        this.s = { away: raw.away ?? null, errands: Array.isArray(raw.errands) ? raw.errands : [], checkpoints: Array.isArray(raw.checkpoints) ? raw.checkpoints : [] };
      } catch {
        /* nothing saved yet */
      }
    }
    if (!d.noTimers) {
      this.timer = setInterval(() => this.tick(), TICK_MS);
      this.timer.unref?.();
    }
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  private save(): void {
    this.s.errands = this.s.errands.slice(-KEEP_ERRANDS);
    this.s.checkpoints = this.s.checkpoints.slice(-KEEP_CHECKPOINTS);
    if (this.d.file) {
      try {
        writeJsonAtomic(this.d.file, this.s);
      } catch {
        /* still works in memory */
      }
    }
    this.d.changed();
  }

  state(): DuetState {
    return JSON.parse(JSON.stringify(this.s)) as DuetState;
  }

  errand(id: string): DuetErrand {
    const e = this.s.errands.find((x) => x.id === id);
    if (!e) throw new RunnerError("not_found", "맡긴 일을 찾지 못했습니다");
    return e;
  }

  open(): DuetCheckpoint[] {
    return this.s.checkpoints.filter((c) => !c.resolvedAt);
  }

  private note(e: DuetErrand, text: string): void {
    e.log.push({ at: this.now(), text: redactSecrets(text).slice(0, 300) });
    if (e.log.length > KEEP_LOG) e.log = e.log.slice(-KEEP_LOG);
  }

  /** Hand over a goal. One errand per folder at a time (the folder's board belongs to it). */
  start(req: StartErrand): DuetErrand {
    const goal = req.goal.trim();
    if (!goal) throw new RunnerError("bad_request", "맡길 일을 쓰세요");
    if (this.s.errands.some((e) => e.root === req.root && (e.state === "running" || e.state === "waiting" || e.state === "planning")))
      throw new RunnerError("busy", "이 폴더에는 진행 중인 맡긴 일이 있습니다. 끝나거나 멈춘 뒤에 새로 맡기세요");
    const budget = typeof req.budgetUsd === "number" && req.budgetUsd > 0 ? Math.round(req.budgetUsd * 100) / 100 : null;
    const e: DuetErrand = {
      id: `du-${randomUUID().slice(0, 8)}`,
      root: req.root,
      project: path.basename(req.root),
      goal: goal.slice(0, 2000),
      by: req.by,
      startedAt: this.now(),
      endedAt: null,
      state: "planning",
      budgetUsd: budget,
      spentUsd: 0,
      confirmPlan: req.confirmPlan === true,
      localOnly: req.localOnly === true,
      tasks: { total: 0, done: 0, running: 0, failed: 0 },
      log: [],
      seen: [],
    };
    this.note(e, `맡김: ${goal.slice(0, 120)}${budget ? ` (상한 ${budget})` : ""}${e.localOnly ? " · 이 PC 모델로만" : ""}`);
    this.s.errands.push(e);
    this.save();
    this.d.log("action", `맡겨 두기(${e.project}): ${goal.slice(0, 80)}`);
    void this.d.plan(req.root, goal, e.localOnly === true).then(
      () => this.planned(e.id),
      (err: Error) => {
        const x = this.s.errands.find((y) => y.id === e.id);
        if (!x) return;
        this.raise(x, "stuck", "일을 나누지 못했습니다", err.message);
      },
    );
    return e;
  }

  /** The board came back from planning: a big plan waits for a person, a small one starts. */
  private planned(id: string): void {
    const e = this.s.errands.find((x) => x.id === id);
    if (!e || e.state !== "planning") return;
    const b = this.d.board(e.root);
    if (!b || b.error || !b.tasks.length) {
      this.raise(e, "stuck", "일을 나누지 못했습니다", b?.error ?? "작업이 하나도 나오지 않았습니다");
      return;
    }
    const writes = b.tasks.filter((t) => WRITE_ROLES.has(t.role)).length;
    const big = b.tasks.length > BIG_TASKS || writes > BIG_WRITES || (e.budgetUsd !== null && b.estUsd > e.budgetUsd);
    this.note(e, `작업 ${b.tasks.length}개로 나눔 (파일을 바꾸는 작업 ${writes}개, 추정 $${b.estUsd.toFixed(2)})`);
    if (big || e.confirmPlan) {
      const why = [b.tasks.length > BIG_TASKS ? `작업 ${b.tasks.length}개` : "", writes > BIG_WRITES ? `파일을 바꾸는 작업 ${writes}개` : "", e.budgetUsd !== null && b.estUsd > e.budgetUsd ? `추정 비용 $${b.estUsd.toFixed(2)}가 상한 $${e.budgetUsd} 초과` : "", e.confirmPlan ? "시작 전에 확인하기로 함" : ""].filter(Boolean).join(", ");
      this.raise(e, "plan", `계획을 확인해 주세요 (${why})`, b.tasks.map((t) => `- ${t.title}${t.risk === "high" ? " (위험 높음)" : ""}`).join("\n"));
      return;
    }
    this.go(e);
  }

  private go(e: DuetErrand): void {
    e.state = "running";
    this.d.setAuto(e.root, true);
    this.d.startReady(e.root);
    this.note(e, "자동 진행 시작");
    this.save();
  }

  /** Open a checkpoint (once per key) and tell the person: an alert that comes back while away, a message otherwise. */
  private raise(e: DuetErrand, kind: DuetCheckpoint["kind"], title: string, detail: string, extra: Partial<DuetCheckpoint> = {}, key = `${e.id}:${kind}`): DuetCheckpoint | null {
    const existing = this.s.checkpoints.find((c) => c.key === key && !c.resolvedAt);
    if (existing) return null;
    const blocks = kind === "plan" || kind === "budget" || kind === "stuck";
    const c: DuetCheckpoint = { id: `cp-${randomUUID().slice(0, 8)}`, key, errandId: e.id, root: e.root, project: e.project, kind, title: redactSecrets(title).slice(0, 200), detail: redactSecrets(detail).slice(0, 2000), at: this.now(), blocks, resolvedAt: null, resolvedBy: null, resolution: null, ...extra };
    this.s.checkpoints.push(c);
    if (blocks) e.state = "waiting";
    this.note(e, kind === "done" ? c.title : `확인 필요: ${c.title}`);
    this.save();
    const text = `${e.project} · ${c.title}`;
    if (kind === "done") this.d.notify(`[맡겨 두기] ${text}`);
    else if (this.s.away) this.d.alert(`duet:${key}`, kind === "review" ? "mid" : "high", `[맡겨 두기] ${text}`);
    else this.d.notify(`[맡겨 두기] ${text}`);
    return c;
  }

  private settle(c: DuetCheckpoint, by: string, resolution: string): void {
    c.resolvedAt = this.now();
    c.resolvedBy = by;
    c.resolution = resolution.slice(0, 300);
  }

  /** Look at every running errand: progress, spend, sessions that wait for a person, consents, the end. */
  tick(): void {
    let dirty = false;
    const sessions = this.d.sessions();
    let inbox: InboxItem[] | null = null;
    for (const e of this.s.errands) {
      if (e.state !== "running" && e.state !== "waiting") continue;
      const b = this.d.board(e.root);
      if (!b) continue;
      const counts = { total: b.tasks.length, done: b.tasks.filter((t) => t.status === "done" || t.status === "skipped").length, running: b.tasks.filter((t) => t.status === "running").length, failed: b.tasks.filter((t) => t.status === "failed").length };
      for (const t of b.tasks) {
        const k = `task:${t.id}:${t.status}`;
        if ((t.status === "done" || t.status === "failed") && !e.seen.includes(k)) {
          e.seen.push(k);
          this.note(e, `${t.status === "done" ? "끝남" : "실패"}: ${t.title}`);
          dirty = true;
        }
      }
      if (JSON.stringify(counts) !== JSON.stringify(e.tasks) || b.spentUsd !== e.spentUsd) dirty = true;
      e.tasks = counts;
      e.spentUsd = b.spentUsd;

      // Spend reached the cap: stop starting new work and ask.
      if (e.budgetUsd !== null && e.spentUsd >= e.budgetUsd && e.state === "running") {
        this.d.setAuto(e.root, false);
        this.raise(e, "budget", `비용 상한 $${e.budgetUsd}에 닿았습니다 (사용 $${e.spentUsd.toFixed(2)})`, "새 작업은 시작하지 않습니다. 진행 중인 세션은 끝까지 갑니다. 상한을 올리거나 여기서 멈추세요");
        dirty = true;
      }

      // Work that failed after its automatic fixes, with nothing else running: a person decides.
      if (e.state === "running" && counts.failed > 0 && counts.running === 0 && b.ready.length === 0) {
        const failed = b.tasks.filter((t) => t.status === "failed");
        this.raise(e, "stuck", `막혔습니다: ${failed.map((t) => t.title).join(", ").slice(0, 120)}`, failed.map((t) => `- ${t.title}: ${t.result.slice(0, 300)}`).join("\n"), {}, `${e.id}:stuck:${failed.map((t) => t.id).join(",")}`);
        dirty = true;
      }

      // A session in this folder that the supervisor hands to a person (danger, or a question it will not answer).
      const here = path.resolve(e.root).toLowerCase();
      for (const s of sessions) {
        if (s.status !== "running" || path.resolve(s.cwd).toLowerCase() !== here) continue;
        const sg = s.suggestion;
        if (!sg || sg.kind !== "escalate") continue;
        // The supervisor labels a held dangerous action "사람 확인 필요 (<reason>)".
        const danger = /\(.+\)/.test(sg.label);
        this.raise(e, danger ? "danger" : "question", `${s.name}: ${sg.label}`, [s.lastLine, sg.rationale].filter(Boolean).join("\n"), { sessionId: s.id }, `${e.id}:session:${s.id}:${sg.id}`);
      }

      // A change in this folder waits for a person's consent (fix or open it; quick ones can go together).
      inbox ??= this.d.inbox();
      for (const it of inbox) {
        if (path.resolve(it.root).toLowerCase() !== here || it.report.createdAt < e.startedAt) continue;
        this.raise(e, "review", `동의 대기: ${it.report.title}`, it.reason, { reportId: it.report.id }, `${e.id}:report:${it.report.id}`);
      }

      // Every task finished: the errand is done.
      if (counts.total > 0 && counts.done === counts.total && counts.running === 0) {
        e.state = "done";
        e.endedAt = this.now();
        this.d.setAuto(e.root, false);
        const mins = Math.round((e.endedAt - e.startedAt) / 60_000);
        // Nothing is committed without a person: say what is left in the folder and where to take it.
        const left = this.leftFiles(e.id);
        const tail = left.length ? `. 커밋하지 않은 파일 ${left.length}개: 맡긴 일의 "변경 보고서 만들기"로 동의받은 뒤 커밋하세요` : "";
        this.raise(e, "done", `끝났습니다: 작업 ${counts.total}개, ${mins}분, $${e.spentUsd.toFixed(2)}${tail}`, [e.goal, ...left.slice(0, 20).map((f) => `- ${f}`)].join("\n"));
        dirty = true;
      }
    }

    // Checkpoints whose cause went away by another route (someone answered in the session, the report was decided).
    const live = new Set(sessions.filter((s) => s.suggestion?.kind === "escalate").map((s) => `${s.id}:${s.suggestion!.id}`));
    let inboxIds: Set<string> | null = null;
    for (const c of this.open()) {
      if ((c.kind === "danger" || c.kind === "question") && c.sessionId && !live.has(c.key.split(":session:")[1] ?? "")) {
        this.settle(c, "DevHub", "세션에서 이미 처리됨");
        dirty = true;
      }
      if (c.kind === "review" && c.reportId) {
        inboxIds ??= new Set((inbox ?? this.d.inbox()).map((i) => i.report.id));
        if (!inboxIds.has(c.reportId)) {
          this.settle(c, "DevHub", "결재함에서 처리됨");
          dirty = true;
        }
      }
    }
    if (dirty) this.save();
  }

  /** A person decides a checkpoint. */
  resolve(id: string, r: Resolve, by: string): DuetCheckpoint {
    const c = this.s.checkpoints.find((x) => x.id === id);
    if (!c) throw new RunnerError("not_found", "확인 지점을 찾지 못했습니다");
    if (c.resolvedAt) throw new RunnerError("bad_request", "이미 처리한 확인 지점입니다");
    const e = this.s.errands.find((x) => x.id === c.errandId);
    if (r.action === "dismiss") {
      this.settle(c, by, "넘김");
    } else if (c.kind === "plan") {
      if (r.action === "approve" && e) {
        this.settle(c, by, "계획 승인");
        this.go(e);
      } else if (r.action === "reject" && e) {
        this.settle(c, by, "계획 거절");
        this.stopErrand(e, by, "계획을 거절함");
      } else throw new RunnerError("bad_request", "계획은 승인 또는 거절만 할 수 있습니다");
    } else if (c.kind === "budget") {
      if (r.action === "raise" && e && r.usd > 0) {
        e.budgetUsd = Math.round(((e.budgetUsd ?? 0) + r.usd) * 100) / 100;
        this.settle(c, by, `상한을 $${e.budgetUsd}로 올림`);
        this.note(e, `상한 $${e.budgetUsd}로 올림 (${by})`);
        this.go(e);
      } else if (r.action === "reject" && e) {
        this.settle(c, by, "여기서 멈춤");
        this.stopErrand(e, by, "비용 상한에서 멈춤");
      } else throw new RunnerError("bad_request", "상한을 올리거나(raise) 멈추세요(reject)");
    } else if (c.kind === "danger" || c.kind === "question") {
      if (r.action === "answer" && c.sessionId) {
        const text = r.text.trim();
        if (!text) throw new RunnerError("bad_request", "보낼 답을 쓰세요");
        this.d.send(c.sessionId, text);
        this.settle(c, by, `답함: ${text.slice(0, 80)}`);
      } else if (r.action === "reject" && c.sessionId) {
        // Escape: the agent stops what it asked for and waits, the session stays.
        this.d.send(c.sessionId, "\x1b");
        this.settle(c, by, "거절(중단 키)");
      } else throw new RunnerError("bad_request", "답을 보내거나(answer) 거절하세요(reject)");
    } else if (c.kind === "stuck") {
      if (r.action === "approve" && e) {
        this.settle(c, by, "다시 이어 가기");
        this.go(e);
      } else if (r.action === "reject" && e) {
        this.settle(c, by, "멈춤");
        this.stopErrand(e, by, "막혀서 멈춤");
      } else throw new RunnerError("bad_request", "이어 가거나(approve) 멈추세요(reject)");
    } else {
      // review and done: decided elsewhere (inbox) or just read.
      this.settle(c, by, r.action === "approve" ? "확인함" : "넘김");
    }
    if (e && e.state === "waiting" && !this.open().some((x) => x.errandId === e.id && x.blocks)) e.state = "running";
    this.save();
    return c;
  }

  /** Files a finished or stopped errand left in its folder, without DevHub's own records. */
  leftFiles(id: string): string[] {
    const e = this.errand(id);
    return (this.d.dirty?.(e.root) ?? []).filter((f) => !/(^|\/)\.devhub\//.test(f.replace(/\\/g, "/")));
  }

  /** The change report made from the errand's result: the errand points to it, and the done checkpoint is read. */
  setReport(id: string, reportId: string, by: string): DuetErrand {
    const e = this.errand(id);
    e.reportId = reportId;
    this.note(e, `변경 보고서를 만듦 (${by})`);
    for (const c of this.open()) if (c.errandId === e.id && c.kind === "done") this.settle(c, by, "보고서로 넘김");
    this.save();
    return e;
  }

  stop(id: string, by: string): DuetErrand {
    const e = this.errand(id);
    if (e.state === "done" || e.state === "stopped") return e;
    this.stopErrand(e, by, "사람이 멈춤");
    this.save();
    return e;
  }

  private stopErrand(e: DuetErrand, by: string, why: string): void {
    e.state = "stopped";
    e.endedAt = this.now();
    this.d.setAuto(e.root, false);
    for (const c of this.open()) if (c.errandId === e.id) this.settle(c, by, why);
    this.note(e, `멈춤: ${why} (${by})`);
  }

  /** Away on: important moments become alerts that come back. Off: the digest of what happened meanwhile. */
  setAway(on: boolean, by: string): { away: DuetAway | null; digest: string | null } {
    if (on) {
      if (!this.s.away) this.s.away = { since: this.now(), by };
      for (const e of this.s.errands) if (e.state === "running") this.d.setAuto(e.root, true);
      this.save();
      return { away: this.s.away, digest: null };
    }
    const since = this.s.away?.since ?? null;
    this.s.away = null;
    this.save();
    return { away: null, digest: since === null ? null : this.digest(since) };
  }

  /** What happened since `since`, for the person coming back: per errand, then what waits for them. */
  digest(since: number): string {
    const mins = Math.max(1, Math.round((this.now() - since) / 60_000));
    const lines: string[] = [`자리 비운 ${mins >= 60 ? `${Math.floor(mins / 60)}시간 ${mins % 60}분` : `${mins}분`} 동안`];
    const touched = this.s.errands.filter((e) => e.log.some((l) => l.at >= since) || e.state === "running" || e.state === "waiting");
    if (!touched.length) lines.push("- 맡긴 일에 변화가 없었습니다");
    for (const e of touched) {
      const done = e.log.filter((l) => l.at >= since && l.text.startsWith("끝남:")).length;
      const failed = e.log.filter((l) => l.at >= since && l.text.startsWith("실패:")).length;
      lines.push(`- ${e.project}: ${STATE_LABEL[e.state]} · 작업 ${e.tasks.done}/${e.tasks.total}${done ? ` (이번에 끝남 ${done})` : ""}${failed ? `, 실패 ${failed}` : ""} · $${e.spentUsd.toFixed(2)}${e.budgetUsd ? ` / $${e.budgetUsd}` : ""}`);
    }
    const open = this.open().filter((c) => c.kind !== "done");
    if (open.length) {
      lines.push(`기다리는 확인 ${open.length}개`);
      for (const c of open.slice(0, 8)) lines.push(`- ${KIND_LABEL[c.kind]} · ${c.project}: ${c.title}`);
    } else lines.push("기다리는 확인은 없습니다");
    return lines.join("\n");
  }

  /** One-paragraph status for the chat tool and the phone. */
  summary(): string {
    const active = this.s.errands.filter((e) => e.state !== "done" && e.state !== "stopped");
    const open = this.open().filter((c) => c.kind !== "done");
    const head = `${this.s.away ? "자리 비움" : "자리에 있음"} · 진행 중인 맡긴 일 ${active.length}개 · 확인 대기 ${open.length}개`;
    const body = active.map((e) => `- ${e.project}: ${STATE_LABEL[e.state]}, 작업 ${e.tasks.done}/${e.tasks.total}, $${e.spentUsd.toFixed(2)} · ${e.goal.slice(0, 60)}`);
    const cps = open.slice(0, 6).map((c) => `- [${c.id}] ${KIND_LABEL[c.kind]} · ${c.project}: ${c.title}`);
    return [head, ...body, ...(cps.length ? ["확인 대기:", ...cps] : [])].join("\n");
  }
}

export const STATE_LABEL: Record<DuetErrand["state"], string> = { planning: "나누는 중", running: "진행 중", waiting: "확인 대기", done: "끝남", stopped: "멈춤" };
export const KIND_LABEL: Record<DuetCheckpoint["kind"], string> = { plan: "계획 확인", danger: "위험한 동작", question: "질문", budget: "비용 상한", stuck: "막힘", review: "동의 대기", done: "끝남" };
