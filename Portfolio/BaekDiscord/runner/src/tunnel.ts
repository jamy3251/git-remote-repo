import { EventEmitter } from "node:events";
import { spawn, type ChildProcess } from "node:child_process";
import type { TunnelStatus } from "./protocol.js";
import { binaryAvailable } from "./presets.js";
import { isWindows } from "./config.js";

type Provider = "ngrok" | "cloudflared";

export interface TunnelOptions {
  /**
   * Local port the tunnel forwards to: the runner's tunnel-only listener, never the main port.
   * A function because that listener's port is known only after it binds.
   */
  port: () => number;
  /** Token embedded in the QR link so a phone can authenticate by scanning. */
  token: string;
  /** Dashboard path opened by the QR code, e.g. /control */
  dashboardPath: string;
  /**
   * An ngrok static domain (one comes free with an ngrok account). The address then stays the same
   * every time, so a phone that added the dashboard to its home screen keeps working without a new QR.
   */
  ngrokDomain?: string | null;
}

/** How the public address is found in the tunnel's log: the fixed domain, or the providers' random ones. */
export function tunnelUrlPattern(domain: string | null): RegExp {
  return domain ? new RegExp(String.raw`https://${domain.replace(/[.]/g, String.raw`\.`)}\b|${URL_RE.source}`, "i") : URL_RE;
}

/** A host name only: it goes on a command line (cmd.exe on Windows), so nothing else may pass. */
export function cleanDomain(v: string | null | undefined): string | null {
  const d = (v ?? "").trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "").toLowerCase();
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(d) && d.length <= 200 ? d : null;
}

const URL_RE = /https:\/\/[a-z0-9.-]+\.(?:ngrok(?:-free)?\.(?:app|dev)|ngrok\.io|trycloudflare\.com)\b/i;

const portOf = (addr: unknown): string | null => /(?::|^)(\d{2,5})\/?$/.exec(String(addr ?? ""))?.[1] ?? null;

/**
 * The address ngrok opened for *our* port, from its JSON log. Only a "started tunnel" line counts: an error
 * line can carry someone else's address ("endpoint https://… is already online"), and a link with the
 * runner's token must never point there.
 */
export function ngrokLogUrl(log: string, port: number): string | null {
  for (const line of log.split(/\r?\n/)) {
    if (!line.includes("started tunnel")) continue;
    try {
      const j = JSON.parse(line) as { msg?: string; url?: string; addr?: string };
      if (j.msg === "started tunnel" && j.url?.startsWith("https://") && portOf(j.addr) === String(port)) return j.url;
    } catch {
      /* a line cut in half */
    }
  }
  return null;
}
/** The same from ngrok's local API, which may belong to another project's ngrok running on this PC. */
export function ngrokApiUrl(body: unknown, port: number): string | null {
  const list = (body as { tunnels?: Array<{ public_url?: string; config?: { addr?: string } }> })?.tunnels;
  return (Array.isArray(list) ? list : []).find((t) => t.public_url?.startsWith("https://") && portOf(t.config?.addr) === String(port))?.public_url ?? null;
}
/** Why ngrok stopped, in words a person can act on. */
export function ngrokProblem(log: string): string | null {
  if (/ERR_NGROK_(334|108)\b|already online|simultaneous ngrok agent sessions/i.test(log)) return "이 ngrok 계정의 주소를 이미 다른 프로그램이 쓰고 있습니다(무료 계정은 한 번에 하나). 그 ngrok을 끄거나, cloudflared를 설치해 쓰세요: winget install Cloudflare.cloudflared";
  if (/ERR_NGROK_(4018|105|107)\b|authtoken/i.test(log)) return "ngrok 로그인이 필요합니다: ngrok config add-authtoken <토큰>";
  return null;
}

/**
 * Starts an outbound tunnel (ngrok or cloudflared) to the runner so a phone or another machine
 * can reach the dashboard. Emits "change" with the new status.
 */
export class TunnelManager extends EventEmitter {
  private proc: ChildProcess | null = null;
  private current: TunnelStatus = {
    provider: null,
    available: { ngrok: binaryAvailable("ngrok"), cloudflared: binaryAvailable("cloudflared") },
    state: "stopped",
    url: null,
    qrSvg: null,
    error: null,
    startedAt: null,
    remoteClients: 0,
    closesAt: null,
  };
  /** Bumped on every start/stop so callbacks from an older tunnel process cannot overwrite the current state. */
  private gen = 0;

  constructor(private opts: TunnelOptions) {
    super();
  }

  status(): TunnelStatus {
    return { ...this.current, available: { ...this.current.available } };
  }

  /** Update the live counters shown with the tunnel; emits only when something changed. */
  annotate(patch: { remoteClients: number; closesAt: number | null }): void {
    if (patch.remoteClients === this.current.remoteClients && patch.closesAt === this.current.closesAt) return;
    this.set(patch);
  }

  /** Provider of the running (or starting) tunnel; decides which forwarded header identifies the client. */
  provider(): Provider | null {
    return this.current.state === "stopped" ? null : this.current.provider;
  }

  private set(patch: Partial<TunnelStatus>): void {
    this.current = { ...this.current, ...patch };
    this.emit("change", this.status());
  }

  async start(provider?: Provider): Promise<TunnelStatus> {
    if (this.proc) return this.status();
    // Looked up again: a tool installed after the runner started counts.
    this.current.available = { ngrok: binaryAvailable("ngrok"), cloudflared: binaryAvailable("cloudflared") };
    // No provider asked for: when ngrok fails (another program holds this account's address, not logged in),
    // try cloudflared once instead of stopping at the error.
    const fallback = (why: string) => {
      if (provider || chosen !== "ngrok" || !this.current.available.cloudflared) return false;
      this.emit("warn", `ngrok으로 열지 못해 cloudflared로 엽니다: ${why.slice(0, 200)}`);
      setTimeout(() => void this.start("cloudflared"), 0);
      return true;
    };
    const chosen: Provider | null = provider ?? (this.current.available.ngrok ? "ngrok" : this.current.available.cloudflared ? "cloudflared" : null);
    if (!chosen) {
      this.set({ state: "error", error: "ngrok 또는 cloudflared가 설치되어 있지 않습니다. (winget install Ngrok.Ngrok / Cloudflare.cloudflared)" });
      return this.status();
    }
    if (!this.current.available[chosen]) {
      this.set({ state: "error", error: `${chosen}이(가) 설치되어 있지 않습니다.` });
      return this.status();
    }
    const port = this.opts.port();
    if (!port) {
      this.set({ state: "error", error: "터널 전용 포트가 아직 열리지 않았습니다. 러너를 다시 시작하세요." });
      return this.status();
    }
    const target = `http://127.0.0.1:${port}`;
    const domain = chosen === "ngrok" ? cleanDomain(this.opts.ngrokDomain) : null;
    const urlRe = tunnelUrlPattern(domain);
    const args =
      chosen === "ngrok"
        ? ["http", target, ...(domain ? ["--url", domain] : []), "--log", "stdout", "--log-format", "json"]
        : ["tunnel", "--url", target, "--no-autoupdate"];
    const file = isWindows ? "cmd.exe" : chosen;
    const fileArgs = isWindows ? ["/d", "/s", "/c", `${chosen} ${args.join(" ")}`] : args;

    const gen = ++this.gen;
    this.set({ provider: chosen, state: "starting", url: null, qrSvg: null, error: null, startedAt: Date.now(), remoteClients: 0, closesAt: null });
    const proc = spawn(file, fileArgs, { windowsHide: true, windowsVerbatimArguments: isWindows, stdio: ["ignore", "pipe", "pipe"] });
    this.proc = proc;
    let buffer = "";
    const onData = (d: string) => {
      buffer += d;
      if (buffer.length > 20_000) buffer = buffer.slice(-10_000);
      if (this.current.url) return;
      const found = chosen === "ngrok" ? ngrokLogUrl(buffer, port) : (buffer.match(urlRe)?.[0] ?? null);
      // cloudflared prints its own API address when a request to it fails.
      if (found && !/^https:\/\/api\./i.test(found)) void this.announce(found, gen);
    };
    proc.stdout?.setEncoding("utf8");
    proc.stderr?.setEncoding("utf8");
    proc.stdout?.on("data", onData);
    proc.stderr?.on("data", onData);
    proc.on("error", (e) => {
      if (gen !== this.gen) return;
      this.proc = null;
      this.set({ state: "error", error: e.message });
    });
    proc.on("close", (code) => {
      // An old process exiting after stop() + start() must not clear the new tunnel.
      if (gen !== this.gen) return;
      this.proc = null;
      if (this.current.state !== "stopped") {
        const tail = buffer.split(/\r?\n/).filter(Boolean).slice(-3).join(" | ");
        // Ending before an address came is a failure whatever the exit code: through cmd.exe ngrok's own code is lost.
        const failed = this.current.state !== "running" || code !== 0;
        const why = (chosen === "ngrok" && ngrokProblem(buffer)) || `${chosen} 종료 (code ${code}) ${tail}`.slice(0, 300);
        if (this.current.state !== "running" && fallback(why)) return;
        this.set({
          state: failed ? "error" : "stopped",
          url: null,
          qrSvg: null,
          error: failed ? why : null,
        });
      }
    });

    // ngrok's JSON log sometimes arrives only after the local API is up; poll it as a fallback.
    if (chosen === "ngrok") {
      const deadline = Date.now() + 20_000;
      const poll = async () => {
        while (!this.current.url && this.proc === proc && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 1500));
          try {
            const res = await fetch("http://127.0.0.1:4040/api/tunnels");
            const url = ngrokApiUrl(await res.json(), port);
            if (url) await this.announce(url, gen);
          } catch {
            /* not up yet */
          }
        }
        if (!this.current.url && this.proc === proc) {
          const why = ngrokProblem(buffer) || "터널 URL을 20초 안에 받지 못했습니다. ngrok 로그인(ngrok config add-authtoken) 여부를 확인하세요.";
          this.stop();
          if (!fallback(why)) this.set({ state: "error", error: why });
        }
      };
      void poll();
    } else {
      setTimeout(() => {
        if (!this.current.url && this.proc === proc) {
          this.set({ state: "error", error: "터널 URL을 30초 안에 받지 못했습니다." });
          this.stop();
        }
      }, 30_000);
    }
    return this.status();
  }

  private async announce(url: string, gen: number): Promise<void> {
    if (this.current.url || gen !== this.gen) return;
    const link = `${url}${this.opts.dashboardPath}#rt=${encodeURIComponent(this.opts.token)}`;
    let qrSvg: string | null = null;
    try {
      const { default: QRCode } = await import("qrcode");
      qrSvg = await QRCode.toString(link, { type: "svg", margin: 1, width: 220 });
    } catch (e) {
      qrSvg = null;
      this.emit("warn", `QR 생성 실패: ${(e as Error).message}`);
    }
    // stop() or a new start() may have happened while the QR code was rendering.
    if (gen !== this.gen || this.current.url) return;
    this.set({ state: "running", url, qrSvg, error: null });
    this.emit("url", url);
  }

  stop(): TunnelStatus {
    const proc = this.proc;
    this.proc = null;
    this.gen += 1;
    if (proc?.pid) {
      if (isWindows) spawn("taskkill", ["/pid", String(proc.pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" });
      else proc.kill("SIGTERM");
    }
    this.set({ state: "stopped", url: null, qrSvg: null, error: null, startedAt: null, remoteClients: 0, closesAt: null });
    return this.status();
  }
}
