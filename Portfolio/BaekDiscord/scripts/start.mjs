#!/usr/bin/env node
// Everyday start: the web app as a production build (fast, no dev compiler), the runner, and the
// phone tunnel (fixed ngrok domain when RUNNER_NGROK_DOMAIN is set). Opens the dashboard when ready.
//   node scripts/start.mjs            build web if its sources changed, start everything, open the browser
//   node scripts/start.mjs --local    no tunnel (this PC only)
//   node scripts/start.mjs --rebuild  build web even if nothing changed
//   node scripts/start.mjs --no-open  do not open the browser
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const web = path.join(root, "web");
const isWindows = process.platform === "win32";
const npm = isWindows ? "npm.cmd" : "npm";
const args = new Set(process.argv.slice(2));
const say = (m) => console.log(`[devhub] ${m}`);

function newestMtime(dir) {
  let newest = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === ".next" || e.name.startsWith(".")) continue;
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else newest = Math.max(newest, fs.statSync(f).mtimeMs);
    }
  };
  walk(dir);
  return newest;
}

const buildId = path.join(web, ".next", "BUILD_ID");
const builtAt = fs.existsSync(buildId) ? fs.statSync(buildId).mtimeMs : 0;
const srcAt = Math.max(...["app", "components", "lib", "public"].filter((d) => fs.existsSync(path.join(web, d))).map((d) => newestMtime(path.join(web, d))), ...["next.config.ts", "package.json"].map((f) => (fs.existsSync(path.join(web, f)) ? fs.statSync(path.join(web, f)).mtimeMs : 0)));
if (args.has("--rebuild") || srcAt > builtAt) {
  say("웹 화면을 빌드합니다 (바뀐 것이 있어서, 1~2분)…");
  const r = spawnSync(npm, ["run", "build", "-w", "web"], { cwd: root, stdio: "inherit", shell: isWindows });
  if (r.status !== 0) {
    say("웹 빌드에 실패했습니다. 위 오류를 확인하세요.");
    process.exit(1);
  }
} else say("웹 빌드가 최신입니다.");

const children = [];
let stopping = false;
function stopAll(code) {
  if (stopping) return;
  stopping = true;
  for (const c of children) {
    if (c.exitCode !== null || !c.pid) continue;
    if (isWindows) spawn("taskkill", ["/pid", String(c.pid), "/t", "/f"], { stdio: "ignore", windowsHide: true });
    else {
      try {
        process.kill(-c.pid, "SIGTERM");
      } catch {
        c.kill("SIGTERM");
      }
    }
  }
  setTimeout(() => process.exit(code), 500).unref();
}

let opened = args.has("--no-open");
// A runner that crashed after running fine comes back by itself, so a phone left connected does not lose the PC overnight.
const restarts = [];
function mayRestart(startedAt, code) {
  const now = Date.now();
  while (restarts.length && now - restarts[0] > 10 * 60_000) restarts.shift();
  if (!code || now - startedAt < 30_000 || restarts.length >= 3) return false;
  restarts.push(now);
  return true;
}

function run(name, cmdArgs, env = {}) {
  const startedAt = Date.now();
  const child = spawn(npm, cmdArgs, { cwd: root, stdio: ["ignore", "pipe", "pipe"], shell: isWindows, detached: !isWindows, env: { ...process.env, ...env } });
  children.push(child);
  for (const [stream, out] of [
    [child.stdout, process.stdout],
    [child.stderr, process.stderr],
  ]) {
    let rest = "";
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      const lines = (rest + chunk).split(/\r?\n/);
      rest = lines.pop() ?? "";
      for (const line of lines) {
        out.write(`[${name}] ${line}\n`);
        const m = line.match(/dashboard: (http\S+)/);
        if (m && !opened) {
          opened = true;
          say(`대시보드: ${m[1].replace(/#rt=.*/, "")} (이 창을 닫으면 DevHub도 꺼집니다)`);
          if (isWindows) spawn("cmd", ["/c", "start", "", m[1]], { stdio: "ignore", windowsHide: true, detached: true }).unref();
          else spawn(process.platform === "darwin" ? "open" : "xdg-open", [m[1]], { stdio: "ignore", detached: true }).unref();
        }
        const t = line.match(/(https:\/\/[a-z0-9.-]+\.(?:ngrok-free\.(?:app|dev)|ngrok\.app|ngrok\.dev|trycloudflare\.com))/i);
        if (t) say(`폰 주소: ${t[1]}/control  (처음이면 PC 대시보드 더보기 → 원격 접속의 QR을 앱으로 찍으세요)`);
      }
    });
  }
  child.on("exit", (code) => {
    if (stopping) return;
    if (mayRestart(startedAt, code)) {
      process.stderr.write(`[${name}] 멈춰서(코드 ${code}) 다시 켭니다.\n`);
      children.splice(children.indexOf(child), 1);
      setTimeout(() => !stopping && run(name, cmdArgs, env), 2000);
      return;
    }
    process.stderr.write(`[${name}] 종료됨 (코드 ${code ?? "?"}). 나머지도 멈춥니다.\n`);
    stopAll(code ?? 1);
  });
}

if (!args.has("--local")) {
  const d = process.env.RUNNER_NGROK_DOMAIN;
  say(d ? `폰 주소: https://${d}/control (처음이면 PC 대시보드 더보기 → 원격 접속의 QR을 앱으로 찍으세요)` : "폰 주소는 대시보드 더보기 → 원격 접속에 나옵니다 (RUNNER_NGROK_DOMAIN을 두면 고정)");
}
run("web", ["run", "start", "-w", "web", "--", "-p", "3000", "-H", "127.0.0.1"]);
run("runner", ["run", "start", "-w", "runner"], args.has("--local") ? {} : { RUNNER_TUNNEL: "1" });
process.on("SIGINT", () => stopAll(0));
process.on("SIGTERM", () => stopAll(0));
