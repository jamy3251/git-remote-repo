#!/usr/bin/env node
// DevHub 남는 기기: 쉬는 PC나 공기계(Termux)가 러너에서 일을 가져가 돌리고 결과를 돌려준다.
// 의존성 없음, Node 18 이상. 이 기기는 포트를 열지 않는다.
//
//   DEVHUB_NODE_TOKEN=dn_... node devhub-node.mjs --hub http://192.168.0.10:7777 --allow "npm ci" --allow "npm test"
//
// --allow "명령"           이 기기에서 돌려도 되는 명령(글자 그대로 같을 때만). 여러 번 쓸 수 있다.
// --allow-prefix "앞부분"  이 말로 시작하는 명령도 허용(셸 기호가 든 것은 거절).
// --idle-only              이 기기의 CPU 사용이 --max-load(기본 30)% 아래일 때만 일을 받는다.
// --ollama 주소 | off      로컬 모델 주소(기본 http://127.0.0.1:11434).
// --token-file 파일, --dir 폴더, --max-jobs N(그만큼 하고 끝냄), --poll 초
//
// 컨테이너로 가두지 않는다. 돌리는 코드는 이 사용자가 읽을 수 있는 파일을 읽을 수 있으니, 내 팀 코드만 돌린다.
import { execFile, execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

const WIN = process.platform === "win32";
const SOURCE_MAX = 50 * 1024 * 1024;
const UNPACKED_MAX = 500 * 1024 * 1024;
const PENDING_MAX = 60_000;
const SHELL_META = /[;&|<>`$()\r\n%^"'!\\{}*?~#]/;

function die(msg) {
  console.error(`[devhub-node] ${msg}`);
  process.exit(1);
}
const say = (msg) => console.log(`[devhub-node] ${new Date().toTimeString().slice(0, 8)} ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const opt = { hub: process.env.DEVHUB_HUB ?? "", token: process.env.DEVHUB_NODE_TOKEN ?? "", allow: [], allowPrefix: [], idleOnly: false, maxLoad: 30, ollama: "http://127.0.0.1:11434", dir: path.join(os.homedir(), ".devhub-node"), maxJobs: 0, poll: 5 };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const v = () => {
    if (argv[i + 1] === undefined) die(`${a} 뒤에 값이 필요합니다`);
    return argv[++i];
  };
  if (a === "--hub") opt.hub = v();
  else if (a === "--token-file") opt.token = fs.readFileSync(v(), "utf8").trim();
  else if (a === "--allow") opt.allow.push(v().trim());
  else if (a === "--allow-prefix") opt.allowPrefix.push(v().trim());
  else if (a === "--idle-only") opt.idleOnly = true;
  else if (a === "--max-load") opt.maxLoad = Number(v()) || 30;
  else if (a === "--ollama") opt.ollama = v();
  else if (a === "--dir") opt.dir = path.resolve(v());
  else if (a === "--max-jobs") opt.maxJobs = Number(v()) || 0;
  else if (a === "--poll") opt.poll = Number(v()) || 5;
  else die(`모르는 옵션: ${a}`);
}

if (!opt.hub) die("--hub 주소가 필요합니다");
if (!/^dn_[\w-]{20,}$/.test(opt.token)) die("기기 토큰이 필요합니다: 환경 변수 DEVHUB_NODE_TOKEN 또는 --token-file");
let hub;
try {
  hub = new URL(opt.hub);
} catch {
  die(`--hub 주소가 올바르지 않습니다: ${opt.hub}`);
}
// 집 안 네트워크와 Tailscale(100.64/10)만 http를 허용한다.
const HOME_NET = /^(localhost|\[::1\]|(127|10)\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+)$/;
if (hub.protocol !== "https:" && !HOME_NET.test(hub.hostname)) die("바깥 주소는 https만 됩니다(토큰과 코드가 그대로 보입니다)");

async function call(method, route, body, timeoutMs = 60_000) {
  const res = await fetch(new URL(`/runner/nodes/agent/${route}`, hub), {
    method,
    redirect: "error",
    headers: { authorization: `Bearer ${opt.token}`, "ngrok-skip-browser-warning": "1", ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status === 401) {
    killTree();
    die("기기 토큰이 거절됐습니다. 등록이 거둬들여졌으면 화면에서 다시 등록하세요");
  }
  return res;
}
async function post(route, body) {
  const res = await call("POST", route, body);
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(j.error ?? `HTTP ${res.status}`), { status: res.status });
  return j;
}

// ---- 이 기기가 할 수 있는 것 ----

function gpuName() {
  return new Promise((resolve) => {
    execFile("nvidia-smi", ["--query-gpu=name", "--format=csv,noheader"], { windowsHide: true, timeout: 5000 }, (e, out) => resolve(e ? null : out.split("\n")[0].trim() || null));
  });
}
let models = [];
async function findModels() {
  if (opt.ollama === "off") return [];
  try {
    const r = await fetch(new URL("/api/tags", opt.ollama), { signal: AbortSignal.timeout(3000) });
    return ((await r.json()).models ?? []).map((m) => m.name);
  } catch {
    return [];
  }
}
async function caps() {
  models = await findModels();
  return { os: process.env.TERMUX_VERSION ? "Android (Termux)" : `${os.type()} ${os.release()}`, arch: process.arch, cpus: os.cpus().length, ramGb: os.totalmem() / 1024 ** 3, gpu: await gpuName(), node: process.version, models, allow: opt.allow, allowPrefix: opt.allowPrefix, idleOnly: opt.idleOnly };
}

/** 0.5초 동안의 CPU 사용률(%). 알려 주지 않는 기기(일부 안드로이드)는 null. */
async function cpuLoad() {
  const sum = () => {
    let idle = 0;
    let all = 0;
    for (const c of os.cpus()) {
      idle += c.times.idle;
      for (const t of Object.values(c.times)) all += t;
    }
    return { idle, all };
  };
  const a = sum();
  await sleep(500);
  const b = sum();
  if (b.all > a.all) return 100 * (1 - (b.idle - a.idle) / (b.all - a.all));
  const avg = os.loadavg()[0];
  return avg > 0 && os.cpus().length ? (100 * avg) / os.cpus().length : null;
}

const allowed = (c) => opt.allow.includes(c) || (!SHELL_META.test(c) && opt.allowPrefix.some((p) => c === p || c.startsWith(`${p} `)));

// ---- 코드 풀기 (tar.gz) ----

function untar(gz, dest) {
  const buf = zlib.gunzipSync(gz, { maxOutputLength: UNPACKED_MAX });
  const str = (b) => {
    const end = b.indexOf(0);
    return b.subarray(0, end < 0 ? b.length : end).toString("utf8");
  };
  let pos = 0;
  let pax = {};
  let files = 0;
  let skipped = 0;
  while (pos + 512 <= buf.length) {
    const h = buf.subarray(pos, pos + 512);
    if (h[0] === 0) break;
    const size = parseInt(str(h.subarray(124, 136)).trim() || "0", 8);
    if (!(size >= 0) || pos + 512 + size > buf.length) throw new Error("받은 코드 묶음이 깨졌습니다");
    const type = String.fromCharCode(h[156] || 48);
    const data = buf.subarray(pos + 512, pos + 512 + size);
    pos += 512 + Math.ceil(size / 512) * 512;
    if (type === "g") continue;
    if (type === "x") {
      // 긴 이름: "<길이> path=<이름>\n"
      pax = {};
      for (let p = 0; p < data.length; ) {
        const sp = data.indexOf(32, p);
        const len = sp < 0 ? 0 : Number(data.subarray(p, sp).toString());
        if (!(len > 0)) break;
        const rec = data.subarray(sp + 1, p + len - 1).toString("utf8");
        pax[rec.slice(0, rec.indexOf("="))] = rec.slice(rec.indexOf("=") + 1);
        p += len;
      }
      continue;
    }
    const prefix = str(h.subarray(345, 500));
    const name = pax.path ?? (prefix ? `${prefix}/${str(h.subarray(0, 100))}` : str(h.subarray(0, 100)));
    pax = {};
    const parts = name.split("/").filter((x) => x && x !== ".");
    if (name.startsWith("/") || parts.includes("..") || (WIN && /[\\:]/.test(name))) throw new Error(`폴더 밖을 가리키는 파일이 있습니다: ${name.slice(0, 100)}`);
    const out = path.join(dest, ...parts);
    if (type === "5") fs.mkdirSync(out, { recursive: true });
    else if (type === "0") {
      fs.mkdirSync(path.dirname(out), { recursive: true });
      const exec = parseInt(str(h.subarray(100, 108)).trim() || "644", 8) & 0o100;
      fs.writeFileSync(out, data, { mode: exec ? 0o755 : 0o644 });
      files++;
    } else skipped++; // 링크는 풀지 않는다
  }
  return { files, skipped };
}

// ---- 일 하나 ----

/** 일에는 프로그램을 찾는 데 필요한 것만 넘긴다. 홈 폴더도 일마다 새로 준다. */
function jobEnv(home) {
  const keep = new Set(["PATH", "PATHEXT", "SYSTEMROOT", "SYSTEMDRIVE", "COMSPEC", "WINDIR", "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMDATA", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "LANG", "PREFIX", "LD_PRELOAD", "LD_LIBRARY_PATH", "ANDROID_ROOT", "ANDROID_DATA"]);
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (keep.has(k.toUpperCase())) env[k] = v;
  const tmp = path.join(home, "tmp");
  fs.mkdirSync(tmp, { recursive: true });
  return { ...env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, "appdata"), LOCALAPPDATA: path.join(home, "localappdata"), TMPDIR: tmp, TEMP: tmp, TMP: tmp, CI: "1", NO_COLOR: "1", npm_config_cache: path.join(opt.dir, "npm-cache") };
}

let child = null;
function killTree() {
  if (!child?.pid) return;
  try {
    if (WIN) execFileSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], { windowsHide: true, stdio: "ignore" });
    else process.kill(-child.pid, "SIGKILL");
  } catch {
    /* 이미 끝남 */
  }
}

function runOne(cmd, cwd, env, onText) {
  return new Promise((resolve) => {
    const c = spawn(cmd, { cwd, env, shell: true, windowsHide: true, detached: !WIN, stdio: ["ignore", "pipe", "pipe"] });
    child = c;
    for (const s of [c.stdout, c.stderr]) {
      s.setEncoding("utf8");
      s.on("data", onText);
    }
    c.on("error", (e) => {
      onText(`${e.message}\n`);
      child = null;
      resolve(1);
    });
    c.on("close", (code) => {
      child = null;
      resolve(code ?? 1);
    });
  });
}

async function ask(job, signal) {
  const model = job.model || models[0];
  if (!model) throw new Error("이 기기에 로컬 모델이 없습니다");
  const r = await fetch(new URL("/api/generate", opt.ollama), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, prompt: job.prompt, stream: false }), signal });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? `로컬 모델 HTTP ${r.status}`);
  return String(j.response ?? "").trim();
}

async function work(job) {
  const dir = path.join(opt.dir, "jobs", `${job.id}-${crypto.randomBytes(3).toString("hex")}`);
  const abort = new AbortController();
  let pending = "";
  let stop = null;
  const add = (t) => {
    pending = (pending + t).slice(-PENDING_MAX);
  };
  const halt = (why) => {
    stop ??= why;
    abort.abort();
    killTree();
  };
  const flush = async () => {
    const text = pending;
    pending = "";
    try {
      if (!(await post("log", { job: job.id, lease: job.lease, text })).keep) halt("cancelled");
    } catch {
      pending = (text + pending).slice(-PENDING_MAX); // 잠깐 끊긴 것은 다음에 다시 보낸다
    }
  };
  let flushing = Promise.resolve();
  const beat = setInterval(() => {
    flushing = flushing.then(flush);
  }, 4000);
  const timer = setTimeout(() => halt("timeout"), job.timeoutMin * 60_000);
  let ok = false;
  let exitCode = null;
  let note = null;
  try {
    if (job.kind === "ask") {
      add(await ask(job, abort.signal));
      ok = true;
    } else {
      const bad = job.commands.find((c) => !allowed(c));
      if (bad) throw new Error(`이 기기가 허용하지 않은 명령입니다: ${bad}`);
      const src = path.join(dir, "src");
      fs.mkdirSync(src, { recursive: true, mode: 0o700 });
      const res = await call("GET", `source/${job.id}?lease=${encodeURIComponent(job.lease)}`, null, 300_000);
      if (!res.ok) throw new Error(`코드를 받지 못했습니다: ${(await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`}`);
      const gz = Buffer.from(await res.arrayBuffer());
      if (gz.length > SOURCE_MAX) throw new Error("코드가 너무 큽니다");
      const u = untar(gz, src);
      add(`코드 파일 ${u.files}개 (커밋 ${String(job.sha).slice(0, 10)})${u.skipped ? `, 링크 ${u.skipped}개는 건너뜀` : ""}\n`);
      const env = jobEnv(path.join(dir, "home"));
      for (const c of job.commands) {
        if (stop) break;
        add(`\n$ ${c}\n`);
        exitCode = await runOne(c, src, env, add);
        if (exitCode !== 0) break;
      }
      ok = !stop && exitCode === 0;
      if (!ok) note = `종료 코드 ${exitCode}`;
    }
  } catch (e) {
    note = e.message;
  }
  clearInterval(beat);
  clearTimeout(timer);
  await flushing;
  if (stop === "timeout") {
    ok = false;
    note = `${job.timeoutMin}분을 넘겨 멈췄습니다`;
  }
  for (let i = 0; i < 4 && stop !== "cancelled"; i++) {
    try {
      await post("done", { job: job.id, lease: job.lease, ok, exitCode, note, text: pending });
      break;
    } catch (e) {
      if (e.status === 409) break;
      await sleep(2000 * (i + 1));
    }
  }
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch (e) {
    say(`작업 폴더를 지우지 못했습니다: ${e.message}`);
  }
  say(stop === "cancelled" ? `취소됨: ${job.title}` : `${ok ? "끝" : "실패"}: ${job.title}${note ? ` (${note})` : ""}`);
}

// ---- 돌기 ----

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    killTree();
    process.exit(0);
  });
}
fs.mkdirSync(path.join(opt.dir, "jobs"), { recursive: true, mode: 0o700 });
for (const d of fs.readdirSync(path.join(opt.dir, "jobs"))) {
  // 꺼지면서 남은 하루 지난 폴더
  const p = path.join(opt.dir, "jobs", d);
  if (Date.now() - fs.statSync(p).mtimeMs > 86_400_000) fs.rmSync(p, { recursive: true, force: true });
}

let helloAt = 0;
let count = 0;
let wait = opt.poll;
let warned = false;
for (;;) {
  try {
    if (Date.now() - helloAt > 10 * 60_000) {
      const r = await post("hello", { caps: await caps() });
      if (!helloAt) say(`"${r.node.name}" 기기로 연결됨. 허용한 명령 ${opt.allow.length + opt.allowPrefix.length}개, 로컬 모델 ${models.length}개`);
      helloAt = Date.now();
    }
    const cpu = opt.idleOnly ? await cpuLoad() : 0;
    if (cpu === null && !warned) {
      warned = true;
      say("이 기기는 CPU 사용량을 알려 주지 않아 일을 받지 않습니다. --idle-only 를 빼면 받습니다");
    }
    const { job } = await post("lease", { busy: cpu === null || cpu > opt.maxLoad });
    wait = opt.poll;
    if (job) {
      say(`시작: ${job.title}`);
      await work(job);
      if (opt.maxJobs && ++count >= opt.maxJobs) process.exit(0);
      continue;
    }
  } catch (e) {
    say(`러너에 닿지 않습니다: ${e.cause?.code ?? e.message}. ${wait}초 뒤 다시`);
    helloAt = 0;
    await sleep(wait * 1000);
    wait = Math.min(wait * 2, 60);
    continue;
  }
  await sleep(opt.poll * 1000);
}
