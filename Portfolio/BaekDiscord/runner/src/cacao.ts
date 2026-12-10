import crypto from "node:crypto";
import type { SessionInfo } from "./protocol.js";
import { redactSecrets } from "./security.js";

/**
 * CaCaoTalk as the control channel (docs/cacaotalk.md). The runner is a "개발 AI" connection in CaCaoTalk's
 * business-system contract (its design 20·22절), the same one a company's ERP adapter speaks:
 *
 * - out: signed events to `POST {CACAO_URL}/api/v1/connect/{id}/events` — a session started, waits for an answer,
 *   asks for permission (an approval card, 허락/거절), finished. They land in the named people's 업무 시스템 inbox and
 *   in any room whose feed takes `dev.`.
 * - in: CaCaoTalk's server calls `{runner}/runner/cacaotalk/...` with the connection's API key: `health`, `query`
 *   (`sessions`, `screen`, `say` = an instruction to the control AI) and `actions` (the answer to a permission card).
 *
 * Only the people in CACAO_EMAILS may look or instruct; CaCaoTalk tells who asked. CaCaoTalk's server sees what goes
 * through it (feeds are not sealed), so answers are masked for secrets like every other notice.
 */

export interface CacaoConfig {
  /** CaCaoTalk server, e.g. http://127.0.0.1:5000 */
  url: string;
  connectorId: string;
  /** the signing secret CaCaoTalk showed once when the connection was made */
  secret: string;
  /** the API key CaCaoTalk sends us as Bearer (set the same in its admin page) */
  key: string;
  /** who may look and instruct, and to whom events and permission cards go */
  emails: string[];
}

export const CACAO_KEY_MIN = 16;
const TEXT_MAX = 800;
const FIELD_MAX = 500;
const CELL_MAX = 200;
const SCREEN_LINES = 30;

/** From CACAO_URL, CACAO_CONNECTOR_ID, CACAO_SECRET, CACAO_KEY, CACAO_EMAILS; null unless all are there. */
export function cacaoConfigFromEnv(env: NodeJS.ProcessEnv): CacaoConfig | null {
  const url = env.CACAO_URL?.trim().replace(/\/+$/, "") ?? "";
  const connectorId = env.CACAO_CONNECTOR_ID?.trim() ?? "";
  const secret = env.CACAO_SECRET?.trim() ?? "";
  const key = env.CACAO_KEY?.trim() ?? "";
  const emails = (env.CACAO_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter((e) => /^[^\s@]+@[^\s@]+$/.test(e));
  if (!url || !/^[0-9a-f]{24}$/i.test(connectorId) || !secret || key.length < CACAO_KEY_MIN || !emails.length) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  } catch {
    return null;
  }
  return { url, connectorId, secret, key, emails };
}

/** What a missing or wrong variable is, for `devhubctl cacao status` and the startup line. */
export function cacaoConfigProblem(env: NodeJS.ProcessEnv): string | null {
  const any = ["CACAO_URL", "CACAO_CONNECTOR_ID", "CACAO_SECRET", "CACAO_KEY", "CACAO_EMAILS"].filter((k) => env[k]?.trim());
  if (!any.length) return null;
  if (cacaoConfigFromEnv(env)) return null;
  const missing = ["CACAO_URL", "CACAO_CONNECTOR_ID", "CACAO_SECRET", "CACAO_KEY", "CACAO_EMAILS"].filter((k) => !env[k]?.trim());
  if (missing.length) return `빠진 값: ${missing.join(", ")}`;
  if ((env.CACAO_KEY ?? "").trim().length < CACAO_KEY_MIN) return `CACAO_KEY는 ${CACAO_KEY_MIN}자 이상`;
  return "CACAO_URL(http/https)·CACAO_CONNECTOR_ID(24자리)·CACAO_EMAILS(메일 주소) 형식을 확인하세요";
}

/** The contract's signature: HMAC-SHA256 of `${t}.${body}`, hex. */
export function cacaoSignature(secret: string, t: number, body: string): string {
  return crypto.createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
}

export interface CacaoDeps {
  list(): SessionInfo[];
  get(id: string): SessionInfo | undefined;
  tail(id: string, lines: number): string[];
  write(id: string, data: string): void;
  /** the session is asking for a tool permission right now */
  isPermission(id: string): boolean;
  /** an instruction to the control AI; its answer */
  say(text: string, who: string): Promise<string>;
  log(level: "info" | "warn" | "error", sessionId: string | null, message: string): void;
  fetch?: typeof fetch;
  now?: () => number;
  /** wait before the one retry of an event (tests shorten it) */
  retryMs?: number;
}

export interface CacaoEvent {
  id: string;
  topic: string;
  title: string;
  summary?: string;
  fields: { label: string; value: string }[];
  people: string[];
  approval?: { ref: string; approvers: string[] };
  at: string;
}

type Reply = { status: number; body: unknown };

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const nameOf = (s: SessionInfo) => s.name || s.id;
const stateWord: Record<string, string> = { starting: "시작 중", working: "작업 중", waiting_input: "입력 대기", idle: "쉬는 중", done: "끝남", error: "오류" };

/** A long answer as fields of at most 500 characters (the contract's limit), at most 20. */
export function answerFields(text: string): { label: string; value: string }[] {
  const clean = redactSecrets(text).trim() || "(빈 답)";
  const out: { label: string; value: string }[] = [];
  for (let i = 0; i < clean.length && out.length < 20; i += FIELD_MAX) out.push({ label: out.length ? "이어서" : "답", value: clean.slice(i, i + FIELD_MAX) });
  return out;
}

export class CacaoBridge {
  private readonly seen = new Map<string, string>();
  /** per session: which permission request is open (its number), so a late answer cannot hit a newer prompt */
  private readonly asks = new Map<string, number>();
  private readonly counts = new Map<string, number>();
  private sent = 0;
  private failed = 0;
  private lastError: string | null = null;

  constructor(
    private readonly cfg: CacaoConfig,
    private readonly deps: CacaoDeps,
  ) {}

  status() {
    return { url: this.cfg.url, connectorId: this.cfg.connectorId, emails: this.cfg.emails, sent: this.sent, failed: this.failed, lastError: this.lastError, open: [...this.asks.keys()] };
  }

  // ---- out ----

  /** Send one event, signed; one retry on a network failure or a 5xx. */
  async send(ev: CacaoEvent): Promise<boolean> {
    const f = this.deps.fetch ?? fetch;
    const body = JSON.stringify(ev);
    const post = async () => {
      const t = Math.floor((this.deps.now ?? Date.now)() / 1000);
      return f(`${this.cfg.url}/api/v1/connect/${this.cfg.connectorId}/events`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-cacaotalk-signature": `t=${t},v1=${cacaoSignature(this.cfg.secret, t, body)}` },
        body,
        signal: AbortSignal.timeout(10_000),
      });
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await post();
        if (res.ok) {
          this.sent += 1;
          this.lastError = null;
          return true;
        }
        this.lastError = `CaCaoTalk ${res.status}`;
        if (res.status < 500) break;
      } catch (e) {
        this.lastError = `CaCaoTalk에 닿지 못함 (${(e as Error)?.message ?? e})`;
      }
      if (attempt === 0) await new Promise((r) => setTimeout(r, this.deps.retryMs ?? 5000));
    }
    this.failed += 1;
    this.deps.log("warn", null, `CaCaoTalk 알림 실패: ${this.lastError}`);
    return false;
  }

  private event(s: SessionInfo, kind: string, title: string, summary: string | null, extra: Partial<CacaoEvent> = {}): CacaoEvent {
    const n = (this.counts.get(`${s.id}:${kind}`) ?? 0) + 1;
    this.counts.set(`${s.id}:${kind}`, n);
    const fields = [
      { label: "세션", value: clip(`${nameOf(s)} (${s.id})`, FIELD_MAX) },
      { label: "폴더", value: clip(s.cwd, FIELD_MAX) },
    ];
    return {
      id: `${s.id}-${kind}-${n}`,
      topic: `dev.${kind}`,
      title: clip(title, 200),
      ...(summary ? { summary: clip(redactSecrets(summary), TEXT_MAX) } : {}),
      fields,
      people: this.cfg.emails,
      at: new Date((this.deps.now ?? Date.now)()).toISOString(),
      ...extra,
    };
  }

  started(s: SessionInfo): void {
    void this.send(this.event(s, "session.started", `시작 · ${nameOf(s)}`, s.goal));
  }

  finished(s: SessionInfo, result: string | null): void {
    this.asks.delete(s.id);
    const ok = s.exitCode === 0 || s.exitCode === null;
    void this.send(this.event(s, "session.done", `${ok ? "끝" : "오류로 끝"} · ${nameOf(s)}`, result ?? s.goal));
  }

  /** Session updates: tell CaCaoTalk when one starts waiting for a person (a permission request is a card). */
  updated(s: SessionInfo): void {
    const key = s.status !== "running" ? "gone" : s.state === "waiting_input" ? (this.deps.isPermission(s.id) ? "permission" : "waiting") : "other";
    const before = this.seen.get(s.id);
    this.seen.set(s.id, key);
    if (key === before) return;
    if (key !== "permission") this.asks.delete(s.id);
    if (key === "gone") {
      this.seen.delete(s.id);
      return;
    }
    if (key === "permission") {
      const n = (this.asks.get(s.id) ?? this.counts.get(`${s.id}:permission`) ?? 0) + 1;
      this.asks.set(s.id, n);
      void this.send(this.event(s, "permission", `권한 요청 · ${nameOf(s)}`, s.stateReason, { approval: { ref: `${s.id}:${n}`, approvers: this.cfg.emails } }));
    } else if (key === "waiting") {
      void this.send(this.event(s, "session.waiting", `입력 대기 · ${nameOf(s)}`, s.stateReason));
    }
  }

  // ---- in ----

  /** `GET|POST {runner}/runner/cacaotalk/<path>` from CaCaoTalk's server; null for a path that is not ours. */
  async handle(path: string, method: string, body: unknown): Promise<Reply | null> {
    if (path === "/cacaotalk/health" && method === "GET") return { status: 200, body: { ok: true, sessions: this.deps.list().filter((s) => s.status === "running").length } };
    if (path === "/cacaotalk/query" && method === "POST") return this.query(body);
    if (path === "/cacaotalk/actions" && method === "POST") return this.act(body);
    return null;
  }

  /** CaCaoTalk names who asked; only the listed people may look or instruct. */
  private who(body: unknown): string | null {
    const email = String((body as { user?: { email?: unknown } })?.user?.email ?? "").trim().toLowerCase();
    return email && this.cfg.emails.includes(email) ? email : null;
  }

  private async query(body: unknown): Promise<Reply> {
    const who = this.who(body);
    if (!who) return { status: 403, body: { message: "허용 목록에 없는 사람입니다" } };
    const b = body as { kind?: unknown; q?: unknown };
    const kind = String(b.kind ?? "");
    const q = typeof b.q === "string" ? b.q.trim() : "";
    if (kind === "sessions") {
      const all = this.deps.list();
      const list = all.filter((s) => s.status === "running" && (!q || nameOf(s).includes(q) || s.cwd.includes(q)));
      return {
        status: 200,
        body: {
          title: list.length ? `실행 중인 세션 ${list.length}개` : "실행 중인 세션이 없습니다",
          fields: [{ label: "전체", value: `${all.length}개 (끝난 것 포함)` }],
          ...(list.length
            ? { head: ["번호", "이름", "상태", "폴더"], rows: list.slice(0, 50).map((s) => [s.id, clip(nameOf(s), CELL_MAX), stateWord[s.state] ?? s.state, clip(s.cwd, CELL_MAX)]) }
            : {}),
        },
      };
    }
    if (kind === "screen") {
      const s = this.find(q);
      if (!s) return { status: 404, body: { message: "그런 세션이 없습니다" } };
      const lines = this.deps
        .tail(s.id, SCREEN_LINES)
        .map((l) => redactSecrets(l).trimEnd())
        .filter((l) => l.trim());
      return {
        status: 200,
        body: {
          title: `화면 · ${nameOf(s)}`,
          fields: [{ label: "상태", value: `${stateWord[s.state] ?? s.state}${s.stateReason ? ` — ${clip(s.stateReason, 300)}` : ""}` }],
          ...(lines.length ? { head: ["마지막 화면"], rows: lines.slice(-SCREEN_LINES).map((l) => [clip(l, CELL_MAX)]) } : {}),
        },
      };
    }
    if (kind === "say") {
      if (!q) return { status: 400, body: { message: "지시할 글이 없습니다" } };
      this.deps.log("info", null, `CaCaoTalk에서 지시(${who}): ${clip(q, 120)}`);
      try {
        const answer = await this.deps.say(q, who);
        return { status: 200, body: { title: "관제 AI", fields: answerFields(answer) } };
      } catch (e) {
        return { status: 200, body: { title: "관제 AI가 답하지 못했습니다", fields: [{ label: "오류", value: clip(String((e as Error)?.message ?? e), FIELD_MAX) }] } };
      }
    }
    return { status: 404, body: { message: "모르는 조회입니다" } };
  }

  private find(q: string): SessionInfo | undefined {
    const running = this.deps.list().filter((s) => s.status === "running");
    if (!q) return running.length === 1 ? running[0] : undefined;
    const low = q.toLowerCase();
    return (
      this.deps.get(q) ??
      running.find((s) => s.id.startsWith(low)) ??
      running.find((s) => nameOf(s).toLowerCase() === low) ??
      running.find((s) => nameOf(s).toLowerCase().includes(low))
    );
  }

  /** The answer to a permission card: only for the request still open, by a listed person. */
  private act(body: unknown): Reply {
    const who = this.who(body);
    if (!who) return { status: 403, body: { result: "refused", message: "허용 목록에 없는 사람입니다" } };
    const b = body as { ref?: unknown; action?: unknown };
    const m = /^([A-Za-z0-9_-]{1,64}):(\d{1,9})$/.exec(String(b.ref ?? ""));
    const action = b.action === "approve" ? "approve" : b.action === "reject" ? "reject" : null;
    if (!m || !action) return { status: 422, body: { result: "refused", message: "모르는 요청입니다" } };
    const [, id, n] = m;
    const s = this.deps.get(id);
    if (!s || s.status !== "running" || this.asks.get(id) !== Number(n) || !this.deps.isPermission(id)) {
      return { status: 200, body: { result: "already", message: "이미 답했거나 끝난 요청입니다" } };
    }
    // "1" is the first option (yes, once) in Claude Code and Codex; Esc turns the request down in both.
    this.deps.write(id, action === "approve" ? "1" : "\x1b");
    this.asks.delete(id);
    this.deps.log("info", id, `CaCaoTalk에서 권한 ${action === "approve" ? "허락" : "거절"} (${who})`);
    return { status: 200, body: { result: "ok", message: action === "approve" ? "허락을 보냈습니다" : "거절을 보냈습니다" } };
  }
}
