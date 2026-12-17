import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NOTIFY_EVENTS, type NotifyConfig, type NotifyEvent } from "./notify.js";
import { parseBriefingAt } from "./teamwork.js";

export interface RunnerConfig {
  /** Links between conversations: output pause (ms) that ends an answer of a session without hooks. Default 8000. */
  linkQuietMs?: number;
  /** Where the runner keeps its state (work log, queue, diffs). Default: `.data` under the working directory. */
  dataDir?: string;
  /** Fetch for the personal news digest (tests pass a fake one; DEVHUB_NEWS=off turns it off). */
  newsFetch?: typeof fetch;
  host: string;
  port: number;
  /**
   * Port of the tunnel-only listener (always 127.0.0.1). The tunnel process connects here, never to
   * `port`, so the runner can tell remote traffic apart from local. 0 picks a free port.
   */
  tunnelPort: number;
  /** Close the tunnel after this long with no remote device connected; 0 never closes on idle. */
  tunnelIdleMs: number;
  /** Close the tunnel this long after it opened, devices or not; 0 means no cap. */
  tunnelMaxMs: number;
  /** ngrok static domain (RUNNER_NGROK_DOMAIN): the remote address stays the same every time. */
  ngrokDomain?: string | null;
  token: string;
  /** Sessions may only start inside this directory tree. */
  cwdRoot: string;
  maxSessions: number;
  /** Ring buffer per session, bytes. */
  historyBytes: number;
  compileTimeoutMs: number;
  runTimeoutMaxMs: number;
  outputCapBytes: number;
  allowedOrigins: string[];
  /** Next.js origin proxied for every non-/runner path, or null to disable. */
  webProxy: string | null;
  /** Dashboard path opened by the tunnel QR code. */
  dashboardPath: string;
  /** Attach Claude Code hooks to interactive Claude sessions (RUNNER_HOOKS=0 turns it off). */
  hooks: boolean;
  /** Messenger progress messages (runner/src/notify.ts). Absent means webhook only, from `supervisor.notifyWebhook`. */
  notify?: NotifyConfig;
  supervisor: {
    enabled: boolean;
    defaultPolicy: "manual" | "assist" | "auto";
    intervalMs: number;
    brain: "auto" | "api" | "claude-cli" | "local" | "heuristic";
    brainModel: string | null;
    apiKey: string | null;
    cliTimeoutMs: number;
    /** Discord-compatible webhook that receives escalations (optional). */
    notifyWebhook: string | null;
  };
}

function loadToken(): string {
  if (process.env.RUNNER_TOKEN) return process.env.RUNNER_TOKEN;
  const file = path.join(process.cwd(), ".runner-token");
  try {
    const t = fs.readFileSync(file, "utf8").trim();
    if (t) return t;
  } catch {
    /* generate below */
  }
  const t = randomBytes(18).toString("base64url");
  fs.writeFileSync(file, t, { encoding: "utf8" });
  return t;
}

export function loadConfig(): RunnerConfig {
  const port = Number(process.env.RUNNER_PORT ?? 7331);
  const safePort = Number.isFinite(port) ? port : 7331;
  const tunnelPort = Number(process.env.RUNNER_TUNNEL_PORT ?? (safePort === 0 ? 0 : safePort + 1));
  const cwdRoot = path.resolve(process.env.RUNNER_CWD_ROOT ?? path.resolve(process.cwd(), "..", "..", ".."));
  return {
    host: process.env.RUNNER_HOST ?? "127.0.0.1",
    port: safePort,
    tunnelPort: Number.isFinite(tunnelPort) && tunnelPort >= 0 ? tunnelPort : 0,
    tunnelIdleMs: nonNegative(process.env.RUNNER_TUNNEL_IDLE_MIN, 60) * 60_000,
    tunnelMaxMs: nonNegative(process.env.RUNNER_TUNNEL_MAX_HOURS, 24) * 3_600_000,
    ngrokDomain: process.env.RUNNER_NGROK_DOMAIN?.trim() || null,
    token: loadToken(),
    cwdRoot,
    maxSessions: Number(process.env.RUNNER_MAX_SESSIONS ?? 12),
    linkQuietMs: Math.max(1000, Number(process.env.RUNNER_LINK_QUIET_MS) || 8000),
    historyBytes: 256 * 1024,
    compileTimeoutMs: 20_000,
    runTimeoutMaxMs: 30_000,
    outputCapBytes: 64 * 1024,
    allowedOrigins: (process.env.RUNNER_ALLOWED_ORIGINS ?? "http://localhost:3000,http://127.0.0.1:3000,http://localhost:7331,http://127.0.0.1:7331")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    webProxy: process.env.RUNNER_WEB_PROXY === "off" ? null : (process.env.RUNNER_WEB_PROXY ?? "http://127.0.0.1:3000"),
    dashboardPath: process.env.RUNNER_DASHBOARD_PATH ?? "/control",
    hooks: process.env.RUNNER_HOOKS !== "0",
    notify: {
      webhook: process.env.SUPERVISOR_NOTIFY_WEBHOOK?.trim() || null,
      telegramToken: process.env.NOTIFY_TELEGRAM_TOKEN?.trim() || null,
      telegramChatId: process.env.NOTIFY_TELEGRAM_CHAT_ID?.trim() || null,
      kakaoRestKey: process.env.NOTIFY_KAKAO_REST_KEY?.trim() || null,
      kakaoClientSecret: process.env.NOTIFY_KAKAO_CLIENT_SECRET?.trim() || null,
      kakaoTokenFile: process.env.NOTIFY_KAKAO_TOKEN_FILE?.trim() || path.join(process.cwd(), ".data", "kakao.json"),
      digestMin: nonNegative(process.env.NOTIFY_DIGEST_MIN, 30),
      events: asEvents(process.env.NOTIFY_EVENTS),
      linkUrl: process.env.NOTIFY_LINK_URL?.trim() || null,
      briefingAt: parseBriefingAt(process.env.NOTIFY_BRIEFING_AT),
      hookUrl: process.env.NOTIFY_HOOK_URL?.trim() || null,
      hookSecret: process.env.NOTIFY_HOOK_SECRET?.trim() || null,
    },
    supervisor: {
      enabled: process.env.SUPERVISOR_ENABLED !== "0",
      defaultPolicy: asPolicy(process.env.SUPERVISOR_DEFAULT_POLICY) ?? "assist",
      intervalMs: Number(process.env.SUPERVISOR_INTERVAL_MS ?? 3000),
      brain: asBrain(process.env.SUPERVISOR_BRAIN) ?? "auto",
      brainModel: process.env.SUPERVISOR_MODEL?.trim() || null,
      apiKey: process.env.ANTHROPIC_API_KEY?.trim() || null,
      cliTimeoutMs: Number(process.env.SUPERVISOR_CLI_TIMEOUT_MS ?? 120_000),
      notifyWebhook: process.env.SUPERVISOR_NOTIFY_WEBHOOK?.trim() || null,
    },
  };
}

function nonNegative(v: string | undefined, fallback: number): number {
  const n = v === undefined || v.trim() === "" ? fallback : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** NOTIFY_EVENTS=start,wait,done,review,digest (default: all). Unknown names are ignored. */
function asEvents(v: string | undefined): NotifyEvent[] {
  if (!v?.trim()) return [...NOTIFY_EVENTS];
  const want = v.split(",").map((s) => s.trim());
  return NOTIFY_EVENTS.filter((e) => want.includes(e));
}

function asPolicy(v: string | undefined): "manual" | "assist" | "auto" | null {
  return v === "manual" || v === "assist" || v === "auto" ? v : null;
}

function asBrain(v: string | undefined): "auto" | "api" | "claude-cli" | "local" | "heuristic" | null {
  return v === "auto" || v === "api" || v === "claude-cli" || v === "local" || v === "heuristic" ? v : null;
}

export const isWindows = os.platform() === "win32";
