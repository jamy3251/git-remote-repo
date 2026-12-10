import type { PlaybookEntry, SessionInfo } from "./protocol.js";
import { compactTail } from "./supervisor/supervisor.js";
import { redactSecrets } from "./security.js";

/**
 * The control AI's overall watch (docs/doctor.md): it looks at every session at once, finds what is going
 * wrong across the parallel work, works out why, and fixes it with a person's yes.
 *
 * Found by rules every scan (cheap, no AI): a session that crashed, one repeating the same error, one silent
 * while "working", one stopped by a usage limit or a login, one waiting on a person for long, two sessions
 * writing the same folder. Then, per problem and only when asked (or when the problem is new and serious), the
 * judgment engine (claude -p on the person's plan) reads the evidence and the troubleshooting dictionary and
 * says the cause, the fix, and one action: send the session a message, interrupt and send, restart it (taking
 * over its own conversation), or nothing. Actions run when a person approves; a session on the "auto" policy
 * gets "send" fixes without asking when DOCTOR_AUTO=1.
 */

export type IssueKind = "crash" | "error-loop" | "stalled" | "limit" | "waiting-long" | "overlap";
export type FixAction = { type: "send"; text: string } | { type: "interrupt-send"; text: string } | { type: "restart"; note?: string } | { type: "none" };

export interface Diagnosis {
  cause: string;
  fix: string;
  action: FixAction;
  by: "ai" | "rule";
  at: number;
}

export interface Issue {
  id: string;
  kind: IssueKind;
  sessionId: string;
  others?: string[];
  severity: "high" | "mid" | "low";
  title: string;
  evidence: string;
  firstSeen: number;
  lastSeen: number;
  diagnosis: Diagnosis | null;
  diagnosing: boolean;
  fixed: { at: number; action: FixAction["type"]; by: "human" | "auto"; result: string } | null;
}

export interface DoctorOverview {
  running: number;
  working: number;
  waiting: number;
  idle: number;
  finishedRecently: number;
  failedRecently: number;
  issues: Issue[];
  scannedAt: number;
  auto: boolean;
}

export interface DoctorDeps {
  list: () => SessionInfo[];
  tail: (id: string, lines: number) => string[];
  /** One completion from the judgment engine; null when there is none (heuristic brain). */
  complete: (system: string, prompt: string) => Promise<string | null>;
  playbook?: (query: string) => PlaybookEntry[];
  send: (id: string, text: string) => void;
  interrupt: (id: string) => void;
  restart: (id: string, note: string | null) => string;
  notify?: (text: string) => void;
  log?: (level: "info" | "warn" | "action", sessionId: string | null, text: string) => void;
  now?: () => number;
  auto?: boolean;
}

const STALL_MS = 10 * 60_000;
const WAIT_LONG_MS = 20 * 60_000;
const RECENT_MS = 30 * 60_000;
const KEEP_FIXED_MS = 60 * 60_000;

const ERROR_LINE = /\b(error|fail(?:ed|ure|s)?|exception|traceback|panic|fatal|cannot|could not|not found|denied|ENOENT|EADDRINUSE|ECONNREFUSED|TS\d{4})\b|오류|실패|에러/i;
// "UnauthorizedAccess" is PowerShell's execution-policy error, not a login problem (found in a real Codex run).
const LIMIT_LINE = /usage limit|rate limit|limit reached|\b429\b|too many requests|quota|credit balance|please (log ?in|login)|not logged in|unauthorized(?!access)|\b401\b|authentication (failed|required|error)|사용 한도|한도에 도달|로그인이 필요|로그인하세요/i;

const norm = (line: string) =>
  line
    .replace(/\d+/g, "#")
    .replace(/0x[0-9a-f]+/gi, "#")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);

/** The same error line (numbers aside) at least `min` times in the tail: the session is going round in circles. */
export function repeatedError(lines: string[], min = 3): { line: string; count: number } | null {
  const counts = new Map<string, { line: string; count: number }>();
  for (const raw of lines) {
    if (!ERROR_LINE.test(raw)) continue;
    const k = norm(raw);
    if (k.length < 8) continue;
    const c = counts.get(k) ?? { line: raw.trim().slice(0, 200), count: 0 };
    c.count += 1;
    counts.set(k, c);
  }
  let best: { line: string; count: number } | null = null;
  for (const c of counts.values()) if (c.count >= min && (!best || c.count > best.count)) best = c;
  return best;
}

const inside = (a: string, b: string) => {
  const x = a.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const y = b.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`);
};

/** What the rules find in the sessions now (no AI). */
export function findIssues(sessions: SessionInfo[], tail: (id: string, n: number) => string[], now: number): Array<Omit<Issue, "firstSeen" | "lastSeen" | "diagnosis" | "diagnosing" | "fixed">> {
  const out: Array<Omit<Issue, "firstSeen" | "lastSeen" | "diagnosis" | "diagnosing" | "fixed">> = [];
  const name = (s: SessionInfo) => s.name || s.id;
  const evidence = (id: string) => redactSecrets(compactTail(tail(id, 60), 3000).join("\n"));
  for (const s of sessions) {
    if (s.status !== "running") {
      // a crash: ended with an error code lately, not a review or a person's kill (exit code null)
      if (s.endedAt && now - s.endedAt < RECENT_MS && typeof s.exitCode === "number" && s.exitCode !== 0 && !s.tags.includes("review")) {
        out.push({ id: `crash:${s.id}`, kind: "crash", sessionId: s.id, severity: "high", title: `${name(s)} 비정상 종료 (코드 ${s.exitCode})`, evidence: evidence(s.id) });
      }
      continue;
    }
    const lines = tail(s.id, 120);
    const recent = lines.slice(-25).join("\n");
    if (LIMIT_LINE.test(recent)) {
      const line = lines.slice(-25).reverse().find((l) => LIMIT_LINE.test(l)) ?? "";
      out.push({ id: `limit:${s.id}`, kind: "limit", sessionId: s.id, severity: "high", title: `${name(s)} 사용 한도·로그인 문제: ${line.trim().slice(0, 80)}`, evidence: evidence(s.id) });
      continue;
    }
    // A conversation's screen is redrawn whole, so one error shows up many times; it is a loop only while the AI still works at it.
    const loop = s.interactive && s.state !== "working" ? null : repeatedError(lines);
    if (loop) out.push({ id: `error-loop:${s.id}`, kind: "error-loop", sessionId: s.id, severity: loop.count >= 5 ? "high" : "mid", title: `${name(s)} 같은 오류 ${loop.count}번: ${loop.line.slice(0, 80)}`, evidence: evidence(s.id) });
    if (s.state === "working" && s.lastOutputAt && now - s.lastOutputAt > STALL_MS) {
      out.push({ id: `stalled:${s.id}`, kind: "stalled", sessionId: s.id, severity: "mid", title: `${name(s)} ${Math.round((now - s.lastOutputAt) / 60_000)}분째 출력 없음 (일하는 중으로 보임)`, evidence: evidence(s.id) });
    }
    if (s.state === "waiting_input" && s.lastOutputAt && now - s.lastOutputAt > WAIT_LONG_MS) {
      out.push({ id: `waiting-long:${s.id}`, kind: "waiting-long", sessionId: s.id, severity: "low", title: `${name(s)} ${Math.round((now - s.lastOutputAt) / 60_000)}분째 사람을 기다림: ${s.stateReason}`, evidence: evidence(s.id) });
    }
  }
  // two running sessions on the same folder (or one inside the other), none in its own worktree
  const running = sessions.filter((s) => s.status === "running" && !s.tags.includes("review") && !/[\\/]\.devhub-worktrees[\\/]/.test(s.cwd));
  const seen = new Set<string>();
  for (const a of running) {
    const group = running.filter((b) => b.id !== a.id && inside(a.cwd, b.cwd));
    if (!group.length) continue;
    const ids = [a.id, ...group.map((g) => g.id)].sort();
    const key = ids.join(",");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id: `overlap:${key}`, kind: "overlap", sessionId: ids[0], others: ids.slice(1), severity: "mid", title: `세션 ${ids.length}개가 같은 폴더에서 일함: ${a.cwd}`, evidence: ids.map((id) => `- ${id}: ${sessions.find((s) => s.id === id)?.name ?? ""} @ ${sessions.find((s) => s.id === id)?.cwd ?? ""}`).join("\n") });
  }
  return out;
}

/** A fix the rules can give without the AI (used when there is no judgment engine). */
export function ruleDiagnosis(issue: Pick<Issue, "kind" | "title">, now: number): Diagnosis {
  const d = (cause: string, fix: string, action: FixAction): Diagnosis => ({ cause, fix, action, by: "rule", at: now });
  switch (issue.kind) {
    case "crash":
      return d("세션이 오류 코드로 끝났습니다. 마지막 출력에 원인이 있습니다.", "같은 대화를 이어받아 다시 시작하고, 끝난 이유부터 확인하게 합니다.", { type: "restart", note: "직전 세션이 비정상 종료됐습니다. 마지막 출력을 보고 원인부터 확인한 뒤 하던 일을 이어서 하세요." });
    case "error-loop":
      return d("같은 오류를 고치지 못한 채 같은 시도를 되풀이하고 있습니다.", "멈추고 접근을 바꾸라고 알립니다.", { type: "interrupt-send", text: "같은 오류가 반복되고 있습니다. 같은 방법을 다시 시도하지 말고, 오류 메시지의 원인을 먼저 확인한 뒤(관련 파일·설정·버전) 다른 방법을 제안하고 진행하세요. 막히면 무엇이 필요한지 말해 주세요." });
    case "stalled":
      return d("오래 출력이 없습니다. 끝나지 않는 명령이나 입력 대기에 걸렸을 수 있습니다.", "지금 무엇을 기다리는지 묻습니다.", { type: "send", text: "10분 넘게 출력이 없습니다. 지금 무엇을 하는 중이고 무엇을 기다리는지 한 줄로 알려 주세요. 끝나지 않는 명령이면 멈추고 다른 방법으로 진행하세요." });
    case "limit":
      return d("AI 계정의 사용 한도나 로그인 문제로 멈췄습니다.", "한도가 풀릴 때까지 기다리거나, 다른 AI가 이어받게 합니다. 로그인 문제는 사람이 터미널에서 로그인해야 합니다.", { type: "none" });
    case "waiting-long":
      return d("사람의 답이나 허락을 오래 기다리고 있습니다.", "세션 카드에서 답하거나 허락하세요.", { type: "none" });
    case "overlap":
      return d("여러 세션이 같은 폴더의 파일을 동시에 바꾸면 서로의 변경을 덮어쓸 수 있습니다.", "하나만 남기거나, 다음부터는 작업 공간(worktree)으로 띄우세요.", { type: "none" });
  }
}

const DIAG_SYSTEM = `당신은 여러 AI 코딩 세션(Claude Code, Codex, 셸)을 동시에 돌리는 관제실의 트러블슈팅 담당입니다. 문제 세션의 증거(최근 출력)를 읽고 원인을 찾아 고칠 방법을 하나 정합니다.
반드시 아래 JSON 하나만 출력하세요:
{"cause":"원인 한두 문장(증거에 근거, 추측이면 추측이라고)","fix":"사람이 이해할 해결 방법 한두 문장","action":{"type":"send|interrupt-send|restart|none","text":"세션에 보낼 메시지(send·interrupt-send일 때)","note":"다시 시작할 때 덧붙일 말(restart일 때)"}}
- send: 세션(AI)에게 지시 메시지를 보냄. interrupt-send: 하던 일을 멈추고(Esc) 보냄. restart: 같은 대화를 이어받아 새로 시작. none: 사람만 할 수 있는 일(로그인, 결제, 결정).
- 파괴적인 일(삭제, force push, 배포, 비밀 값)을 시키지 마세요. 세션에게 보내는 메시지는 구체적인 다음 행동으로.`;

export function parseDiagnosis(text: string | null, now: number): Diagnosis | null {
  if (!text) return null;
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]) as { cause?: unknown; fix?: unknown; action?: { type?: unknown; text?: unknown; note?: unknown } };
    const cause = typeof j.cause === "string" ? j.cause.trim().slice(0, 600) : "";
    const fix = typeof j.fix === "string" ? j.fix.trim().slice(0, 600) : "";
    if (!cause) return null;
    const t = j.action?.type;
    const msg = typeof j.action?.text === "string" ? j.action.text.trim().slice(0, 1500) : "";
    const action: FixAction =
      (t === "send" || t === "interrupt-send") && msg ? { type: t, text: msg } : t === "restart" ? { type: "restart", note: typeof j.action?.note === "string" ? j.action.note.slice(0, 400) : undefined } : { type: "none" };
    return { cause, fix, action, by: "ai", at: now };
  } catch {
    return null;
  }
}

export class Doctor {
  private issues = new Map<string, Issue>();
  private scannedAt = 0;
  private timer: NodeJS.Timeout | null = null;

  constructor(private deps: DoctorDeps) {}

  private now() {
    return this.deps.now?.() ?? Date.now();
  }

  start(intervalMs = 30_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.scan(), intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Look at every session; new serious problems get diagnosed (and told) right away. */
  async scan(): Promise<Issue[]> {
    const now = this.now();
    this.scannedAt = now;
    const found = findIssues(this.deps.list(), this.deps.tail, now);
    const live = new Set(found.map((f) => f.id));
    const fresh: Issue[] = [];
    for (const f of found) {
      const had = this.issues.get(f.id);
      if (had && !had.fixed) {
        Object.assign(had, { title: f.title, evidence: f.evidence, severity: f.severity, lastSeen: now });
        continue;
      }
      // a problem that came back after a fix is a new one
      const issue: Issue = { ...f, firstSeen: now, lastSeen: now, diagnosis: null, diagnosing: false, fixed: null };
      this.issues.set(f.id, issue);
      fresh.push(issue);
    }
    for (const [id, i] of this.issues) {
      const gone = !live.has(id);
      if (gone && !i.fixed) this.issues.delete(id);
      else if (i.fixed && now - i.fixed.at > KEEP_FIXED_MS) this.issues.delete(id);
    }
    for (const i of fresh) {
      this.deps.log?.(i.severity === "high" ? "warn" : "info", i.sessionId, `관제: ${i.title}`);
      if (i.severity === "high") {
        this.deps.notify?.(`[DevHub 관제] ${i.title}`);
        void this.diagnose(i.id).catch(() => {});
      }
    }
    return [...this.issues.values()];
  }

  overview(): DoctorOverview {
    const now = this.now();
    const all = this.deps.list();
    const running = all.filter((s) => s.status === "running");
    const ended = all.filter((s) => s.status !== "running" && s.endedAt && now - s.endedAt < RECENT_MS);
    const order = { high: 0, mid: 1, low: 2 };
    return {
      running: running.length,
      working: running.filter((s) => s.state === "working" || s.state === "starting").length,
      waiting: running.filter((s) => s.state === "waiting_input").length,
      idle: running.filter((s) => s.state === "idle").length,
      finishedRecently: ended.length,
      failedRecently: ended.filter((s) => typeof s.exitCode === "number" && s.exitCode !== 0).length,
      issues: [...this.issues.values()].sort((a, b) => Number(!!a.fixed) - Number(!!b.fixed) || order[a.severity] - order[b.severity] || b.lastSeen - a.lastSeen),
      scannedAt: this.scannedAt,
      auto: this.deps.auto === true,
    };
  }

  get(id: string): Issue | null {
    return this.issues.get(id) ?? null;
  }

  /** Ask the judgment engine for the cause and a fix; the rules answer when there is no engine. */
  async diagnose(id: string): Promise<Issue> {
    const issue = this.issues.get(id);
    if (!issue) throw new Error("그 문제가 없습니다 (이미 풀렸을 수 있습니다)");
    if (issue.diagnosing) return issue;
    issue.diagnosing = true;
    try {
      const s = this.deps.list().find((x) => x.id === issue.sessionId);
      const pb = this.deps.playbook?.(`${issue.title} ${issue.evidence.split("\n").filter((l) => ERROR_LINE.test(l)).slice(-3).join(" ")}`.slice(0, 400)) ?? [];
      const prompt = [
        `## 문제\n${issue.title} (종류: ${issue.kind})`,
        s ? `## 세션\n${s.name} · ${s.preset} · ${s.agent ?? "셸"} · 상태 ${s.state} (${s.stateReason}) · 폴더 ${s.cwd}${s.goal ? `\n목표: ${s.goal}` : ""}` : "",
        `## 최근 출력\n${issue.evidence || "(없음)"}`,
        pb.length ? `## 난제 해결 사전에서 찾은 비슷한 사례\n${pb.slice(0, 3).map((p) => `- ${p.title}: 원인 ${p.cause ?? ""} / 해결 ${p.fix ?? ""}`.slice(0, 400)).join("\n")}` : "",
      ]
        .filter(Boolean)
        .join("\n\n");
      let d: Diagnosis | null = null;
      try {
        d = parseDiagnosis(await this.deps.complete(DIAG_SYSTEM, prompt), this.now());
      } catch (e) {
        this.deps.log?.("warn", issue.sessionId, `관제 진단 실패, 규칙으로 대신함: ${(e as Error).message.slice(0, 120)}`);
      }
      issue.diagnosis = d ?? ruleDiagnosis(issue, this.now());
      this.deps.log?.("info", issue.sessionId, `관제 진단: ${issue.diagnosis.cause.slice(0, 120)} → ${issue.diagnosis.fix.slice(0, 120)}`);
      if (this.deps.auto && s?.policy === "auto" && issue.diagnosis.action.type === "send") await this.fix(id, "auto");
      return issue;
    } finally {
      issue.diagnosing = false;
    }
  }

  /** Carry out the diagnosed action. */
  async fix(id: string, by: "human" | "auto" = "human"): Promise<Issue> {
    const issue = this.issues.get(id);
    if (!issue) throw new Error("그 문제가 없습니다 (이미 풀렸을 수 있습니다)");
    if (issue.fixed) throw new Error("이미 조치했습니다");
    if (!issue.diagnosis) await this.diagnose(id);
    const a = issue.diagnosis!.action;
    let result = "";
    if (a.type === "send") {
      this.deps.send(issue.sessionId, a.text);
      result = "세션에 메시지를 보냈습니다";
    } else if (a.type === "interrupt-send") {
      this.deps.interrupt(issue.sessionId);
      await new Promise((r) => setTimeout(r, 600));
      this.deps.send(issue.sessionId, a.text);
      result = "하던 일을 멈추고 메시지를 보냈습니다";
    } else if (a.type === "restart") {
      result = this.deps.restart(issue.sessionId, a.note ?? null);
    } else throw new Error("사람이 직접 해야 하는 일입니다: " + issue.diagnosis!.fix);
    issue.fixed = { at: this.now(), action: a.type, by, result };
    this.deps.log?.("action", issue.sessionId, `관제 조치(${by === "auto" ? "자동" : "사람 승인"}): ${issue.title} → ${result}`);
    return issue;
  }

  /** One text for the control chat and the MCP. */
  text(): string {
    const o = this.overview();
    const lines = [`실행 ${o.running} (일하는 중 ${o.working} · 기다림 ${o.waiting} · 쉼 ${o.idle}) · 최근 30분 끝남 ${o.finishedRecently}(실패 ${o.failedRecently})`];
    if (!o.issues.length) lines.push("문제 없음");
    for (const i of o.issues) {
      lines.push(`- [${i.id}] ${i.severity === "high" ? "심각" : i.severity === "mid" ? "주의" : "참고"} ${i.title}${i.fixed ? ` (조치함: ${i.fixed.result})` : ""}`);
      if (i.diagnosis && !i.fixed) lines.push(`  원인: ${i.diagnosis.cause} / 해결: ${i.diagnosis.fix} / 조치: ${i.diagnosis.action.type}`);
    }
    return lines.join("\n");
  }
}
