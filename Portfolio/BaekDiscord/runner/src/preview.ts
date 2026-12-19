import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { PreviewRun, PreviewShot } from "./protocol.js";
import { RunnerError } from "./errors.js";

/**
 * 프리뷰: see a change running, not only read it. Starts the project's own dev server (or serves a
 * static folder), waits for its address, and takes PC and phone width screenshots with a headless
 * Edge/Chrome that never shows a window and is muted. The shots can be attached to a change report.
 *
 * Only processes this module started are stopped, by their own pid (the whole tree on Windows), and
 * a preview server stops by itself after IDLE_MS.
 */

const IDLE_MS = 30 * 60_000;
/** Headless Chrome will not make a window narrower than ~500px; narrow views are drawn scaled to this width. */
const FRAME_WIDTH = 520;
const START_TIMEOUT_MS = 120_000;
export const SIZES = [
  { name: "PC", width: 1280, height: 800 },
  { name: "폰", width: 390, height: 844 },
];
const URL_RE = /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0):(\d{2,5})[^\s'"\x1b]*/;

export function findBrowser(env = process.env): string | null {
  const list = [
    env.DEVHUB_BROWSER,
    env.CHROME_PATH,
    ...(process.platform === "win32"
      ? [
          "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
          "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
          "C:/Program Files/Google/Chrome/Application/chrome.exe",
          path.join(os.homedir(), "AppData/Local/Google/Chrome/Application/chrome.exe"),
        ]
      : process.platform === "darwin"
        ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"]
        : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge"]),
  ];
  for (const p of list) if (p && fs.existsSync(p)) return p;
  return null;
}

/** How to run a project: its package.json script, or a static folder. */
export function detectCommand(cwd: string): { kind: "npm"; script: string } | { kind: "static"; dir: string } | null {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(cwd, "package.json"), "utf8")) as { scripts?: Record<string, string> };
    for (const s of ["dev", "start", "preview", "serve"]) if (pkg.scripts?.[s]) return { kind: "npm", script: s };
  } catch {
    /* no package.json */
  }
  for (const d of ["", "public", "dist", "build", "out"]) if (fs.existsSync(path.join(cwd, d, "index.html"))) return { kind: "static", dir: path.join(cwd, d) };
  return null;
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });
}

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".svg": "image/svg+xml", ".gif": "image/gif", ".webp": "image/webp", ".glb": "model/gltf-binary", ".wasm": "application/wasm", ".ico": "image/x-icon", ".woff2": "font/woff2" };

/** A tiny static server on 127.0.0.1 for folders with an index.html. Also serves the phone frame. */
export function staticServer(dir: string | null, port: number): Promise<http.Server> {
  const base = dir ? path.resolve(dir) : null;
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    if (u.pathname === "/__devhub_frame") {
      const target = u.searchParams.get("u") ?? "";
      const w = Math.min(1200, Math.max(200, Number(u.searchParams.get("w")) || 390));
      const h = Math.min(2000, Math.max(200, Number(u.searchParams.get("h")) || 844));
      if (!/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\//.test(target)) {
        res.writeHead(400).end();
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      // The page lays out at w px, then is scaled to fill the (wider) window exactly: no empty strip beside it.
      const scale = FRAME_WIDTH / w;
      res.end(`<!doctype html><html><body style="margin:0;overflow:hidden;background:#fff"><iframe src="${target.replace(/"/g, "%22")}" style="border:0;width:${w}px;height:${h}px;display:block;background:#fff;transform:scale(${scale});transform-origin:0 0"></iframe></body></html>`);
      return;
    }
    if (!base) {
      res.writeHead(404).end();
      return;
    }
    let p = path.normalize(path.join(base, decodeURIComponent(u.pathname)));
    if (!p.startsWith(base)) {
      res.writeHead(403).end();
      return;
    }
    try {
      if (fs.statSync(p).isDirectory()) p = path.join(p, "index.html");
      const body = fs.readFileSync(p);
      res.writeHead(200, { "content-type": TYPES[path.extname(p).toLowerCase()] ?? "application/octet-stream", "cache-control": "no-store" });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise((resolve, reject) => {
    srv.once("error", reject);
    srv.listen(port, "127.0.0.1", () => resolve(srv));
  });
}

/** Headless screenshot. Headless Chrome will not make a window narrower than ~500px, so narrow sizes go through a frame page. */
export async function screenshot(browser: string, url: string, width: number, height: number, out: string, frameBase: string | null, waitMs = 6000): Promise<void> {
  const narrow = width < 520;
  const target = narrow && frameBase ? `${frameBase}/__devhub_frame?u=${encodeURIComponent(url)}&w=${width}&h=${height}` : url;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-shot-"));
  // Async on purpose: the page may be served by this same process (static server, phone frame).
  try {
    const err = await new Promise<string>((resolve) => {
      const child = spawn(
        browser,
        [
          "--headless=new",
          "--disable-gpu",
          "--mute-audio",
          "--hide-scrollbars",
          "--no-first-run",
          "--no-default-browser-check",
          "--disable-extensions",
          `--user-data-dir=${profile}`,
          `--window-size=${narrow ? `${FRAME_WIDTH},${Math.round((height * FRAME_WIDTH) / width)}` : `${width},${height}`}`,
          `--virtual-time-budget=${waitMs}`,
          `--screenshot=${path.resolve(out)}`,
          target,
        ],
        { windowsHide: true },
      );
      let text = "";
      child.stderr?.on("data", (b: Buffer) => (text = (text + b.toString("utf8")).slice(-2000)));
      const timer = setTimeout(() => child.pid && killTree(child.pid), waitMs + 40_000);
      child.once("error", (e) => {
        clearTimeout(timer);
        resolve(e.message);
      });
      child.once("exit", () => {
        clearTimeout(timer);
        resolve(text);
      });
    });
    if (!fs.existsSync(out)) throw new RunnerError("internal", `화면을 찍지 못했습니다: ${err.split("\n").filter((l) => !/LoadEnclave|task_manager/.test(l)).join(" ").slice(0, 200)}`);
  } finally {
    // The browser may hold the profile a moment after it exits.
    setTimeout(() => fs.rm(profile, { recursive: true, force: true }, () => undefined), 2000).unref();
  }
}

interface Live {
  run: PreviewRun;
  child: ChildProcess | null;
  server: http.Server | null;
  frame: http.Server | null;
  frameBase: string | null;
  lastUse: number;
  log: string[];
}

export function killTree(pid: number): void {
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true });
  else {
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        /* gone */
      }
    }
  }
}

export class PreviewManager {
  private live = new Map<string, Live>();
  private timer: NodeJS.Timeout;

  constructor(private o: { dir: string; browser?: () => string | null; spawnNpm?: (cwd: string, script: string, port: number) => ChildProcess }) {
    this.timer = setInterval(() => this.reap(), 60_000);
    this.timer.unref();
  }

  list(): PreviewRun[] {
    return [...this.live.values()].map((l) => ({ ...l.run, shots: [...l.run.shots] })).sort((a, b) => b.startedAt - a.startedAt);
  }

  get(id: string): PreviewRun | null {
    const l = this.live.get(id);
    return l ? { ...l.run, shots: [...l.run.shots] } : null;
  }

  shotFile(id: string, file: string): string | null {
    if (!/^[\w-]+\.png$/.test(file) || !/^pv-[\w-]+$/.test(id)) return null;
    const p = path.join(this.o.dir, id, file);
    return fs.existsSync(p) ? p : null;
  }

  logOf(id: string): string[] {
    return this.live.get(id)?.log.slice(-80) ?? [];
  }

  private reap(): void {
    for (const [id, l] of this.live) if (l.run.state !== "stopped" && Date.now() - l.lastUse > IDLE_MS) this.stop(id);
  }

  /** Start (or reuse) a preview server for a folder. Resolves when it answers or fails. */
  async start(input: { root: string; cwd: string; url?: string | null; reportId?: string | null }): Promise<PreviewRun> {
    for (const l of this.live.values())
      if (l.run.cwd === input.cwd && (l.run.state === "ready" || l.run.state === "shot") && !input.url) {
        l.lastUse = Date.now();
        l.run.reportId = input.reportId ?? l.run.reportId;
        return { ...l.run };
      }
    const id = `pv-${randomUUID().slice(0, 8)}`;
    const run: PreviewRun = { id, root: input.root, cwd: input.cwd, state: "starting", sessionId: null, command: null, url: null, reportId: input.reportId ?? null, shots: [], startedAt: Date.now(), error: null };
    const l: Live = { run, child: null, server: null, frame: null, frameBase: null, lastUse: Date.now(), log: [] };
    this.live.set(id, l);
    try {
      const fp = await freePort();
      l.frame = await staticServer(null, fp);
      l.frameBase = `http://127.0.0.1:${fp}`;
      if (input.url) {
        if (!/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/.test(input.url)) throw new RunnerError("bad_request", "이 PC 안의 주소(localhost)만 미리 볼 수 있습니다");
        run.url = input.url;
        run.command = "(이미 켜진 주소)";
      } else {
        const how = detectCommand(input.cwd);
        if (!how) throw new RunnerError("bad_request", "실행 방법을 찾지 못했습니다: package.json의 dev/start 스크립트나 index.html이 없습니다. 이미 켜진 주소를 넣어 주세요");
        const port = await freePort();
        if (how.kind === "static") {
          l.server = await staticServer(how.dir, port);
          run.command = `정적 파일 ${path.relative(input.cwd, how.dir) || "."}`;
          run.url = `http://127.0.0.1:${port}/`;
        } else {
          run.command = `npm run ${how.script} (PORT=${port})`;
          const child = this.o.spawnNpm
            ? this.o.spawnNpm(input.cwd, how.script, port)
            : spawn(process.platform === "win32" ? "npm.cmd" : "npm", ["run", how.script], { cwd: input.cwd, env: { ...process.env, PORT: String(port), BROWSER: "none", FORCE_COLOR: "0" }, windowsHide: true, shell: process.platform === "win32", detached: process.platform !== "win32" });
          l.child = child;
          run.url = await new Promise<string>((resolve, reject) => {
            const timer = setTimeout(() => reject(new RunnerError("internal", "2분 안에 주소가 나오지 않았습니다")), START_TIMEOUT_MS);
            const on = (b: Buffer) => {
              const text = b.toString("utf8");
              for (const line of text.split(/\r?\n/)) if (line.trim()) l.log.push(line.replace(/\x1b\[[0-9;]*m/g, "").slice(0, 400));
              if (l.log.length > 400) l.log.splice(0, l.log.length - 400);
              const m = URL_RE.exec(text.replace(/\x1b\[[0-9;]*m/g, ""));
              if (m) {
                clearTimeout(timer);
                resolve(m[0].replace("0.0.0.0", "127.0.0.1").replace(/[).,]+$/, ""));
              }
            };
            child.stdout?.on("data", on);
            child.stderr?.on("data", on);
            child.once("error", (e) => {
              clearTimeout(timer);
              reject(new RunnerError("internal", `실행하지 못했습니다: ${e.message}`));
            });
            child.once("exit", (code) => {
              clearTimeout(timer);
              reject(new RunnerError("internal", `실행이 끝나 버렸습니다(코드 ${code}): ${l.log.slice(-3).join(" / ").slice(0, 300)}`));
            });
          });
        }
      }
      run.state = "ready";
    } catch (e) {
      run.state = "failed";
      run.error = (e as Error).message;
      this.cleanup(l);
    }
    return { ...run };
  }

  /** Take the standard shots (or given sizes) of a ready preview, optionally a sub path. */
  async shoot(id: string, opts: { path?: string | null; sizes?: Array<{ name: string; width: number; height: number }> } = {}): Promise<PreviewRun> {
    const l = this.live.get(id);
    if (!l) throw new RunnerError("not_found", "그런 미리보기가 없습니다");
    if (l.run.state !== "ready" && l.run.state !== "shot") throw new RunnerError("bad_request", l.run.error ?? "아직 준비되지 않았습니다");
    const browser = (this.o.browser ?? findBrowser)();
    if (!browser) throw new RunnerError("cli_missing", "Edge나 Chrome을 찾지 못했습니다. DEVHUB_BROWSER에 경로를 넣어 주세요");
    l.lastUse = Date.now();
    const base = l.run.url!;
    const url = opts.path ? new URL(opts.path.replace(/^\/*/, "/"), base).toString() : base;
    const dir = path.join(this.o.dir, id);
    fs.mkdirSync(dir, { recursive: true });
    const shots: PreviewShot[] = [];
    for (const s of (opts.sizes ?? SIZES).slice(0, 4)) {
      const file = `${Date.now().toString(36)}-${s.width}x${s.height}.png`;
      await screenshot(browser, url, s.width, s.height, path.join(dir, file), l.frameBase);
      shots.push({ name: `${s.name}${opts.path ? ` ${opts.path}` : ""}`, width: s.width, height: s.height, file });
    }
    l.run.shots = [...shots, ...l.run.shots].slice(0, 12);
    l.run.state = "shot";
    return { ...l.run, shots: [...l.run.shots] };
  }

  readShot(id: string, file: string): Buffer | null {
    const p = this.shotFile(id, file);
    return p ? fs.readFileSync(p) : null;
  }

  private cleanup(l: Live): void {
    if (l.child?.pid && l.child.exitCode === null) killTree(l.child.pid);
    l.server?.close();
    l.frame?.close();
    l.child = null;
    l.server = null;
    l.frame = null;
  }

  stop(id: string): PreviewRun {
    const l = this.live.get(id);
    if (!l) throw new RunnerError("not_found", "그런 미리보기가 없습니다");
    this.cleanup(l);
    l.run.state = "stopped";
    return { ...l.run };
  }

  stopAll(): void {
    for (const id of this.live.keys()) this.stop(id);
    clearInterval(this.timer);
  }
}
