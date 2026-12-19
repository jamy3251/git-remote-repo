/**
 * Progress messages to the owner's messenger: session started, waiting for input, finished (with what
 * changed), cross-review verdict, and a periodic status digest.
 *
 * Channels (any mix, all optional):
 *   discord   SUPERVISOR_NOTIFY_WEBHOOK            Discord-compatible webhook
 *   telegram  NOTIFY_TELEGRAM_TOKEN + _CHAT_ID     bot message
 *   kakao     NOTIFY_KAKAO_REST_KEY                KakaoTalk "나에게 보내기"; tokens from `devhubctl kakao login`
 *   hook      NOTIFY_HOOK_URL + NOTIFY_HOOK_SECRET  signed JSON webhook for another program (a team messenger
 *                                                  bot, CaCaoTalk's inlet). Signed like CaCaoTalk's own webhooks.
 *
 * Text is masked with redactSecrets before it leaves the machine. A failing channel never blocks the
 * others or the runner: failures go to `onError`.
 */
import fs from "node:fs";
import path from "node:path";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { redactSecrets, registerExactSecret } from "./security.js";
import type { HookDelivery, SessionInfo, WorkLogEntry } from "./protocol.js";

export type NotifyEvent = "start" | "wait" | "done" | "review" | "digest" | "briefing" | "pm" | "crew" | "outside";
export const NOTIFY_EVENTS: readonly NotifyEvent[] = ["start", "wait", "done", "review", "digest", "briefing", "pm", "crew", "outside"];

export interface NotifyConfig {
  webhook: string | null;
  telegramToken: string | null;
  telegramChatId: string | null;
  kakaoRestKey: string | null;
  kakaoClientSecret: string | null;
  kakaoTokenFile: string;
  /** Minutes between status digests while sessions run; 0 turns the digest off. */
  digestMin: number;
  events: NotifyEvent[];
  /** Link put on messages that support one (the dashboard address you open from the phone). */
  linkUrl: string | null;
  /** Local time ("09:00") of the daily team briefing from handoff records; null turns it off. */
  briefingAt?: string | null;
  /** Signed JSON webhook (another program); both or neither. */
  hookUrl?: string | null;
  hookSecret?: string | null;
}

type Fetch = typeof fetch;

export interface NotifyChannel {
  name: "discord" | "telegram" | "kakao" | "hook";
  /** `event` is what the message is about (start, done, pm, ...); channels that carry only text ignore it. */
  send(text: string, event?: string): Promise<void>;
}

export interface SendResult {
  channel: string;
  ok: boolean;
  error?: string;
}

const clip = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

export function discordChannel(url: string, f: Fetch = fetch): NotifyChannel {
  return {
    name: "discord",
    async send(text) {
      const res = await f(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: clip(text, 1900) }) });
      if (!res.ok && res.status !== 204) throw new Error(`webhook ${res.status}`);
    },
  };
}

export function telegramChannel(token: string, chatId: string, f: Fetch = fetch): NotifyChannel {
  registerExactSecret(token);
  return {
    name: "telegram",
    async send(text) {
      const res = await f(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text: clip(text, 4000), disable_web_page_preview: true }),
      });
      if (!res.ok) throw new Error(`telegram ${res.status}`);
    },
  };
}

export interface KakaoTokens {
  access_token: string;
  refresh_token: string;
  /** Epoch ms after which the access token is refreshed. */
  expires_at: number;
}

/** KakaoTalk text template limit. Longer messages are cut, so the first lines carry the point. */
export const KAKAO_TEXT_MAX = 200;
const KAKAO_SEND = "https://kapi.kakao.com/v2/api/talk/memo/default/send";
export const KAKAO_TOKEN_URL = "https://kauth.kakao.com/oauth/token";

export function readKakaoTokens(file: string): KakaoTokens | null {
  try {
    const t = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<KakaoTokens>;
    if (typeof t.access_token !== "string" || typeof t.refresh_token !== "string") return null;
    return { access_token: t.access_token, refresh_token: t.refresh_token, expires_at: Number(t.expires_at) || 0 };
  } catch {
    return null;
  }
}

export function writeKakaoTokens(file: string, t: KakaoTokens): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(t, null, 2), { encoding: "utf8", mode: 0o600 });
}

export function kakaoChannel(opts: { restKey: string; clientSecret: string | null; tokenFile: string; linkUrl: string | null }, f: Fetch = fetch, now: () => number = Date.now): NotifyChannel {
  const link = opts.linkUrl ?? "http://127.0.0.1:7331/control";

  async function refresh(t: KakaoTokens): Promise<KakaoTokens> {
    const body = new URLSearchParams({ grant_type: "refresh_token", client_id: opts.restKey, refresh_token: t.refresh_token });
    if (opts.clientSecret) body.set("client_secret", opts.clientSecret);
    const res = await f(KAKAO_TOKEN_URL, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded;charset=utf-8" }, body });
    if (!res.ok) throw new Error(`kakao 토큰 갱신 실패 ${res.status}: devhubctl kakao login 을 다시 실행하세요`);
    const j = (await res.json()) as { access_token: string; expires_in?: number; refresh_token?: string };
    // Kakao returns a new refresh token only when the old one is close to expiring.
    const next: KakaoTokens = { access_token: j.access_token, refresh_token: j.refresh_token ?? t.refresh_token, expires_at: now() + Math.max(60, (j.expires_in ?? 21_600) - 300) * 1000 };
    writeKakaoTokens(opts.tokenFile, next);
    return next;
  }

  async function post(t: KakaoTokens, text: string): Promise<Response> {
    registerExactSecret(t.access_token);
    registerExactSecret(t.refresh_token);
    const template = { object_type: "text", text: clip(text, KAKAO_TEXT_MAX), link: { web_url: link, mobile_web_url: link }, button_title: "관제 열기" };
    return f(KAKAO_SEND, {
      method: "POST",
      headers: { authorization: `Bearer ${t.access_token}`, "content-type": "application/x-www-form-urlencoded;charset=utf-8" },
      body: new URLSearchParams({ template_object: JSON.stringify(template) }),
    });
  }

  return {
    name: "kakao",
    async send(text) {
      // Read every time: `devhubctl kakao login` may have replaced the file while the runner runs.
      let t = readKakaoTokens(opts.tokenFile);
      if (!t) throw new Error("kakao 로그인이 필요합니다: devhubctl kakao login");
      if (t.expires_at <= now()) t = await refresh(t);
      let res = await post(t, text);
      if (res.status === 401) res = await post(await refresh(t), text);
      if (!res.ok) throw new Error(`kakao ${res.status}`);
    },
  };
}

// ---- signed webhook ---------------------------------------------------------------------------

/** Retries after a failed delivery: 1, 5 and 30 minutes (CaCaoTalk goes on to hours; a progress note goes stale sooner). */
export const HOOK_RETRY_MS = [60_000, 5 * 60_000, 30 * 60_000];
/** A receiver should refuse signatures older than this (replay). */
export const HOOK_TOLERANCE_S = 300;
export const HOOK_SECRET_MIN = 16;

/**
 * `X-DevHub-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>`: the same scheme as
 * CaCaoTalk's `X-CaCao-Signature`, so a receiver written for one checks the other.
 */
export function signHook(secret: string, body: string, t: number): string {
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
}

/** Check a signature header on a body (for receivers and tests). */
export function verifyHook(secret: string, body: string, header: string | null | undefined, nowS = Math.floor(Date.now() / 1000)): boolean {
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header?.trim() ?? "");
  if (!m) return false;
  const t = Number(m[1]);
  if (Math.abs(nowS - t) > HOOK_TOLERANCE_S) return false;
  const want = Buffer.from(signHook(secret, body, t).split("v1=")[1], "hex");
  const got = Buffer.from(m[2], "hex");
  return want.length === got.length && timingSafeEqual(want, got);
}

export interface HookOptions {
  /** Schedules a retry; tests pass a fake. */
  later?: (fn: () => void, ms: number) => void;
  onGiveUp?: (delivery: string, error: string) => void;
  now?: () => number;
}

export function hookChannel(url: string, secret: string, f: Fetch = fetch, opts: HookOptions = {}): NotifyChannel {
  registerExactSecret(secret);
  const later =
    opts.later ??
    ((fn, ms) => {
      const t = setTimeout(fn, ms);
      t.unref?.();
    });
  const now = opts.now ?? Date.now;
  const post = async (d: HookDelivery): Promise<void> => {
    const body = JSON.stringify(d);
    const res = await f(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-devhub-event": d.event, "x-devhub-delivery": d.delivery, "x-devhub-signature": signHook(secret, body, Math.floor(now() / 1000)) },
      body,
    });
    if (!res.ok) throw new Error(`hook ${res.status}`);
  };
  const retry = (d: HookDelivery, attempt: number) => {
    if (attempt >= HOOK_RETRY_MS.length) return;
    later(() => {
      post(d).catch((e: Error) => {
        if (attempt + 1 >= HOOK_RETRY_MS.length) opts.onGiveUp?.(d.delivery, e.message);
        else retry(d, attempt + 1);
      });
    }, HOOK_RETRY_MS[attempt]);
  };
  return {
    name: "hook",
    async send(text, event = "message") {
      const project = /^\[DevHub PM\] (.+)$/m.exec(text)?.[1]?.trim() ?? null;
      const d: HookDelivery = { source: "devhub", event, delivery: randomUUID(), at: now(), text: clip(text, 4000), project };
      try {
        await post(d);
      } catch (e) {
        // The same delivery id goes again, so a receiver can drop a repeat it already handled.
        retry(d, 0);
        throw e;
      }
    },
  };
}

export function buildChannels(cfg: NotifyConfig, f: Fetch = fetch, hookOpts: HookOptions = {}): NotifyChannel[] {
  const out: NotifyChannel[] = [];
  if (cfg.webhook) out.push(discordChannel(cfg.webhook, f));
  if (cfg.telegramToken && cfg.telegramChatId) out.push(telegramChannel(cfg.telegramToken, cfg.telegramChatId, f));
  if (cfg.kakaoRestKey) out.push(kakaoChannel({ restKey: cfg.kakaoRestKey, clientSecret: cfg.kakaoClientSecret, tokenFile: cfg.kakaoTokenFile, linkUrl: cfg.linkUrl }, f));
  // Without a secret a receiver cannot tell DevHub from anyone else: no secret, no hook.
  if (cfg.hookUrl && cfg.hookSecret && cfg.hookSecret.length >= HOOK_SECRET_MIN) out.push(hookChannel(cfg.hookUrl, cfg.hookSecret, f, hookOpts));
  return out;
}

export class Notifier {
  constructor(
    private channels: NotifyChannel[],
    private events: readonly NotifyEvent[] = NOTIFY_EVENTS,
    private onError: (channel: string, message: string) => void = () => {},
  ) {}

  get names(): string[] {
    return this.channels.map((c) => c.name);
  }

  get enabled(): boolean {
    return this.channels.length > 0;
  }

  wants(event: NotifyEvent): boolean {
    return this.enabled && this.events.includes(event);
  }

  /** Send to every channel. Never throws: each channel reports its own result. */
  async send(text: string, event = "message"): Promise<SendResult[]> {
    const masked = redactSecrets(text);
    return Promise.all(
      this.channels.map(async (c): Promise<SendResult> => {
        try {
          await c.send(masked, event);
          return { channel: c.name, ok: true };
        } catch (e) {
          const error = redactSecrets((e as Error).message).slice(0, 160);
          this.onError(c.name, error);
          return { channel: c.name, ok: false, error };
        }
      }),
    );
  }

  /** Send only when this kind of event is turned on. */
  async emit(event: NotifyEvent, text: string | null): Promise<void> {
    if (text && this.wants(event)) await this.send(text, event);
  }
}

// ---- message text ---------------------------------------------------------------------------

const STATE_LABEL: Record<string, string> = { starting: "시작 중", working: "작업 중", waiting_input: "입력 대기", idle: "대기", error: "오류", done: "완료", killed: "중단" };

export function duration(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 1) return "1분 미만";
  return m < 60 ? `${m}분` : `${Math.floor(m / 60)}시간 ${m % 60}분`;
}

const folderName = (cwd: string): string => cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd;

type Named = Pick<SessionInfo, "id" | "name" | "preset" | "goal"> & { prompt?: string | null };

/**
 * What to call a session in a message. A session started without a name is called "<preset>-<id>",
 * which says nothing on a phone, so its goal (or instruction) stands in.
 */
export function displayName(s: Named): string {
  if (s.name !== `${s.preset}-${s.id}`) return s.name;
  const first = (s.goal?.trim() || s.prompt?.trim() || "").split(/\r?\n/)[0].trim();
  return first ? clip(first, 50) : s.name;
}

export function formatStarted(s: SessionInfo): string {
  const title = displayName(s);
  const goal = s.goal?.trim() ?? "";
  // The goal line is dropped when the title already says all of it.
  const goalLine = goal && goal !== title ? [`목표: ${clip(goal, 300)}`] : [];
  return [`[DevHub] 시작: ${title}`, `폴더: ${folderName(s.cwd)} · ${s.preset}`, ...goalLine].join("\n");
}

/** Longest answer put into a message whole; longer ones are cut here. */
export const RESULT_MAX = 800;

/** The answer of a run-once session: its output without the runner's own lines. Null when empty. */
export function resultText(tail: string[]): string | null {
  const text = tail
    .filter((l) => !l.startsWith("[runner]"))
    .join("\n")
    .trim();
  return text ? clip(text, RESULT_MAX) : null;
}

/**
 * `result` is the answer of a run-once session (see resultText). It replaces the one-line summary,
 * which only keeps the last output line. Interactive sessions pass none: their output is screen
 * drawing, not an answer.
 */
export function formatFinished(e: WorkLogEntry, result: string | null = null): string {
  const head = e.status === "exited" && (e.exitCode ?? 0) === 0 ? "완료" : e.status === "killed" ? "중단" : `실패${e.exitCode !== null ? ` (코드 ${e.exitCode})` : ""}`;
  const git = e.git && e.git.files.length ? `파일 ${e.git.files.length}개 (+${e.git.insertions} −${e.git.deletions})` : "파일 변경 없음";
  const body = result ?? (e.summary ? clip(e.summary, 400) : "");
  const cost = e.usage && e.usage.priced && e.usage.costUsd > 0 ? ` · 추정 ${e.usage.costUsd < 0.01 ? "$0.01 미만" : `$${e.usage.costUsd.toFixed(2)}`}` : "";
  return [`[DevHub] ${head}: ${displayName(e)}`, `${duration(e.endedAt - e.startedAt)} · ${git}${cost}`, ...(body ? [body] : [])].join("\n");
}

export function formatReview(name: string, verdict: string, summary: string): string {
  return [`[DevHub] 교차검증 ${verdict}: ${name}`, ...(summary ? [clip(summary, 300)] : [])].join("\n");
}

/** Status of every running session, or null when nothing runs (no message then). */
export function formatDigest(sessions: SessionInfo[], now: number): string | null {
  const running = sessions.filter((s) => s.status === "running");
  if (!running.length) return null;
  const count = (state: string) => running.filter((s) => s.state === state).length;
  const parts = [`작업 중 ${count("working")}`, `입력 대기 ${count("waiting_input")}`];
  if (count("error")) parts.push(`오류 ${count("error")}`);
  const time = new Date(now).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });
  // Waiting sessions first: they are the ones that need the reader.
  const order = (s: SessionInfo) => (s.state === "waiting_input" ? 0 : s.state === "error" ? 1 : 2);
  const lines = [...running]
    .sort((a, b) => order(a) - order(b))
    .map((s) => `- ${displayName(s)}: ${STATE_LABEL[s.state] ?? s.state}${s.stateReason ? `, ${clip(s.stateReason, 60)}` : ""} (${duration(now - s.createdAt)}째)`);
  return [`[DevHub] 진행 상황 ${time}`, parts.join(" · "), ...lines].join("\n");
}
