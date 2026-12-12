#!/usr/bin/env node
/**
 * devhubctl — command-line client for the DevHub runner (so Claude Code / scripts can drive sessions).
 *
 *   devhubctl health
 *   devhubctl sessions [--json]
 *   devhubctl create --preset claude-print --cwd D:\Projects\X --prompt "..." [--name n] [--goal g] [--policy assist|auto|manual]
 *                   [--allow-overlap]            겹치는 폴더에 실행 중인 세션이 있어도 시작
 *                   [--no-hooks]                 Claude Code hook을 붙이지 않음(상태는 출력으로 추정)
 *   devhubctl send <id> "text" [--no-enter]
 *   devhubctl output <id> [--lines 60]
 *   devhubctl kill <id>
 *   devhubctl wrapup <id>        (AI가 인계 기록을 쓴 뒤 닫기)
 *   devhubctl workspace <id>
 *   devhubctl events [--limit 50]
 *   devhubctl chat "지시" [--confirm]
 *   devhubctl tunnel status|start|stop
 *   devhubctl fs [path]                          폴더 목록(프로젝트 표시 포함)
 *   devhubctl worklog [--limit 10]               끝난 작업 내역(결과·교차검증)
 *   devhubctl review <worklog id> [--reviewer auto|codex|claude] [--mode review|challenge] [--wait]
 *                                               다른 AI가 읽기 전용으로 교차검증. --wait 이면 결과까지 기다림
 *   devhubctl claude [claude 인자...]             이 폴더에서 Claude Code를 러너 세션으로 실행하고 이 창에 붙음.
 *                                               폰 대시보드와 같은 화면을 공유. Ctrl+] = 분리(세션은 계속 실행)
 *   devhubctl attach <id>                        실행 중인 세션을 이 창에 붙임 (Ctrl+] 분리)
 *   devhubctl notify status|test|now             메신저 알림: 설정된 채널 보기 / 시험 메시지 / 지금 진행 상황 보내기
 *   devhubctl handoff [list|init|compact] [폴더] 인계 기록: 보기 / 시작(.devhub/handoffs 생성) / 60일 지난 기록을 하나로 묶기(--days N)
 *   devhubctl queue [cancel <id>]                세션 자리가 없어 기다리는 작업 보기 / 빼기
 *   devhubctl notify briefing                    나에게 온 것·어제 내 세션·팀 인계 기록 브리핑을 지금 보내기
 *   devhubctl kakao login [--port 7341]          카카오톡 "나에게 보내기" 로그인(브라우저에서 한 번 동의).
 *                                               NOTIFY_KAKAO_REST_KEY 필요, 토큰은 runner/.data/kakao.json 에 저장
 *   devhubctl cacao                              CaCaoTalk 연결 상태 (보낸 알림·실패·열린 권한 요청)
 *   devhubctl convs [--cwd D] [--limit N]         이 PC의 Claude Code·Codex 대화 목록 (이어받을 것 고르기)
 *   devhubctl takeover <claude|codex> <id> [--to claude|codex|claude-print|codex-exec] [--note T] [--dry]
 *                                                 다른 AI가 하던 대화·기억을 그대로 이어받아 새 세션 시작
 *   devhubctl links                              이어진 AI 대화창 연결 보기
 *   devhubctl link <from id> <to id> [--both] [--max 6] [--note "목적"] [--send-last]
 *   devhubctl room <id> <id> <id> [...] [--max 6] [--note "목적"]   대화창 3~6개가 차례로 말하는 방
 *                                               두 대화형 Claude·Codex 세션 잇기: from의 답이 끝나면 바로 to로 (docs/links.md)
 *   devhubctl unlink <연결 id> | link pause <id> | link resume <id>
 *   devhubctl mcp                                MCP 서버(stdio)로 실행: Claude Desktop·Cursor·Gemini CLI 등이 작업반에 참여
 *                                               (= node runner/bin/devhub-mcp.mjs, docs/crew.md)
 *   devhubctl help | --help | -h                 이 도움말
 *
 * 변경 보고서·임시 저장·통제 (docs/review.md). [폴더]를 빼면 지금 폴더:
 *   devhubctl report [폴더] [--title "한 줄"] [--note "왜"] [--paths a.ts,b.ts]   바뀐 파일로 보고서 만들기
 *   devhubctl reports [폴더]                     보고서 목록
 *   devhubctl approve|reject|comment <보고서 id> [폴더] [--note ..]   동의 / 반대(이유 필수) / 의견
 *   devhubctl commit <보고서 id> [폴더] [--message ..]   동의 받은 보고서를 검토한 그대로 커밋
 *   devhubctl snapshot [폴더] [--message ..] [--paths ..]   git 숨은 ref에 임시 저장 · snapshots [폴더]
 *   devhubctl control | freeze [--reason ..] | resume | digest [--send]   총괄 현황과 전체 멈춤
 *   devhubctl usage [--week 87] [--window 40]                    토큰·사용량(앱의 %로 한도 보정)
 *   devhubctl ask "질문" [--cwd 폴더]                             프로젝트 지식에 묻기
 *   devhubctl minutes [--file 대화.txt | --debate id | --crew] [--title ..]  회의록
 *
 * 알림 채널은 러너 환경 변수로 켭니다: NOTIFY_TELEGRAM_TOKEN + NOTIFY_TELEGRAM_CHAT_ID,
 * NOTIFY_KAKAO_REST_KEY, SUPERVISOR_NOTIFY_WEBHOOK(디스코드). 자세한 설정은 docs/notify.md.
 *
 * 같은 폴더(또는 상위·하위)에 쓰기 세션이 이미 돌고 있으면 create와 claude는 멈추고 겹치는 세션을
 * 보여 줍니다. claude는 그 자리에서 y/N을 묻고, create는 --allow-overlap을 붙여 다시 실행합니다.
 * 종료 코드: 0 성공, 1 실패(메시지와 고칠 방법을 stderr에 출력).
 *
 * Shortcut: runner/bin/dclaude.cmd 를 PATH에 두면 `dclaude --continue` 처럼 claude 대신 씁니다.
 *
 * Connection: DEVHUB_RUNNER_URL (default http://127.0.0.1:7331) and DEVHUB_RUNNER_TOKEN
 * (default: contents of runner/.runner-token next to this script, or RUNNER_TOKEN).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const baseUrl = (process.env.DEVHUB_RUNNER_URL ?? "http://127.0.0.1:7331").replace(/\/$/, "");

function token() {
  if (process.env.DEVHUB_RUNNER_TOKEN) return process.env.DEVHUB_RUNNER_TOKEN;
  if (process.env.RUNNER_TOKEN) return process.env.RUNNER_TOKEN;
  try {
    return fs.readFileSync(path.join(here, "..", ".runner-token"), "utf8").trim();
  } catch {
    return "";
  }
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else flags[key] = true;
    } else positional.push(a);
  }
  return { positional, flags };
}

async function api(method, route, body) {
  const res = await fetch(`${baseUrl}/runner${route}`, {
    method,
    headers: { authorization: `Bearer ${token()}`, "content-type": "application/json", "ngrok-skip-browser-warning": "1" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error(json.error ?? `${res.status} ${res.statusText}`);
    e.info = json;
    throw e;
  }
  return json;
}

function wsUrl() {
  const u = new URL(`${baseUrl}/runner/ws`);
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  u.searchParams.set("token", token());
  return u.toString();
}

async function openWs() {
  const { default: WebSocket } = await import("ws");
  const ws = new WebSocket(wsUrl(), { headers: { Origin: new URL(baseUrl).origin, "ngrok-skip-browser-warning": "1" } });
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  return ws;
}

/** Quote one argument for the runner's `cmd /d /s /c "..."` (Windows) or `sh -lc` wrapper. */
function quoteArg(a) {
  if (/^[A-Za-z0-9_\-.,:=@/\\]+$/.test(a)) return a;
  return process.platform === "win32" ? `"${a.replace(/"/g, '\\"')}"` : `'${a.replace(/'/g, "'\\''")}'`;
}

/**
 * Mirror a runner session into this console: raw keystrokes go to the PTY, its output comes back
 * here, and this console owns the PTY size so the phone sees exactly what the PC sees.
 */
async function attachConsole(id, { announce } = {}) {
  const ws = await openWs();
  const out = process.stdout;
  const send = (m) => ws.readyState === 1 && ws.send(JSON.stringify(m));
  const size = () => send({ type: "resize", id, cols: out.columns || 100, rows: out.rows || 30, owner: true });
  let detached = false;

  const restore = () => {
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    process.stdin.pause();
  };
  const done = (code, msg) => {
    restore();
    if (msg) out.write(`\r\n${msg}\r\n`);
    ws.close();
    process.exit(code);
  };

  ws.on("message", (raw) => {
    const m = JSON.parse(String(raw));
    if ((m.type === "history" || m.type === "output") && m.id === id) out.write(m.data);
    else if (m.type === "exit" && m.id === id) done(m.exitCode ?? 0, `[devhub] 세션 종료 (${m.status}${m.exitCode !== null ? ` · code ${m.exitCode}` : ""})`);
    else if (m.type === "removed" && m.id === id) done(0, "[devhub] 세션이 제거됐습니다");
    else if (m.type === "error" && /no session/.test(m.message)) done(1, `[devhub] ${m.message}`);
  });
  ws.on("close", () => {
    if (!detached) done(1, "[devhub] 러너 연결이 끊겼습니다. 세션은 러너에서 계속 실행 중일 수 있습니다.");
  });

  if (announce) out.write(`${announce}\r\n`);
  send({ type: "attach", id });
  size();
  out.on("resize", size);
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.on("data", (buf) => {
    const data = buf.toString("utf8");
    const cut = data.indexOf("\u001d"); // Ctrl+]
    if (cut >= 0) {
      if (cut > 0) send({ type: "input", ids: [id], data: data.slice(0, cut) });
      detached = true;
      return done(0, `[devhub] 분리했습니다. 세션 ${id}은(는) 계속 실행 중 — 다시 붙기: devhubctl attach ${id}`);
    }
    send({ type: "input", ids: [id], data });
  });
}

const stateIcon = { starting: "…", working: "▶", waiting_input: "?", idle: "·", error: "✗", done: "✓", killed: "■" };

function printSessions(list) {
  if (!list.length) return console.log("(세션 없음)");
  for (const s of list) {
    const sug = s.suggestion ? `  ⇢ ${s.suggestion.kind}: ${s.suggestion.label}` : "";
    console.log(`${stateIcon[s.state] ?? " "} ${s.id}  ${s.name.padEnd(22)} ${s.preset.padEnd(12)} ${s.state.padEnd(13)} ${s.policy.padEnd(6)} ${s.cwd}`);
    if (s.goal) console.log(`    목표: ${s.goal}`);
    if (s.lastLine) console.log(`    └ ${s.lastLine}`);
    if (sug) console.log(sug);
  }
}

const RELATION = { same: "같은 폴더", parent: "상위 폴더", child: "하위 폴더", root: "작업 폴더 전체" };

function printOverlaps(overlaps) {
  console.error("겹치는 폴더에서 이미 실행 중인 세션이 있습니다 (두 에이전트가 같은 파일을 고치면 서로 덮어씁니다):");
  for (const o of overlaps ?? []) console.error(`  ${o.id}  ${o.name}  ${RELATION[o.relation] ?? o.relation}  ${o.cwd}`);
}

function askYesNo(question) {
  return new Promise((resolve) => {
    process.stdout.write(question);
    process.stdin.setEncoding("utf8");
    process.stdin.resume();
    process.stdin.once("data", (d) => {
      process.stdin.pause();
      resolve(/^y(es)?$/i.test(String(d).trim()));
    });
  });
}

/**
 * One-time KakaoTalk consent for "나에게 보내기". Opens nothing by itself: prints the address, waits
 * for the redirect on localhost, exchanges the code and stores the tokens where the runner reads them.
 */
async function kakaoLogin(flags) {
  const restKey = process.env.NOTIFY_KAKAO_REST_KEY?.trim();
  if (!restKey) throw new Error("NOTIFY_KAKAO_REST_KEY 가 없습니다. 카카오 개발자 콘솔의 REST API 키를 환경 변수로 넣으세요 (docs/notify.md).");
  const port = Number(flags.port ?? 7341);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("--port 는 1에서 65535 사이 정수입니다.");
  const redirect = `http://localhost:${port}/kakao/callback`;
  const file = process.env.NOTIFY_KAKAO_TOKEN_FILE?.trim() || path.join(here, "..", ".data", "kakao.json");
  const { default: http } = await import("node:http");
  const { randomBytes } = await import("node:crypto");
  const state = randomBytes(12).toString("hex");
  const authorize = `https://kauth.kakao.com/oauth/authorize?${new URLSearchParams({ client_id: restKey, redirect_uri: redirect, response_type: "code", scope: "talk_message", state })}`;

  const code = await new Promise((resolve, reject) => {
    const page = (res, status, text) => {
      res.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
      res.end(text);
    };
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", redirect);
      if (url.pathname !== "/kakao/callback") return page(res, 404, "not found");
      const done = (err, value) => {
        server.close();
        clearTimeout(timer);
        return err ? reject(err) : resolve(value);
      };
      if (url.searchParams.get("state") !== state) {
        page(res, 400, "state 값이 다릅니다. devhubctl kakao login 을 다시 실행하세요.");
        return done(new Error("state 값이 달라 중단했습니다."));
      }
      const c = url.searchParams.get("code");
      if (!c) {
        page(res, 400, `동의가 완료되지 않았습니다: ${url.searchParams.get("error_description") ?? url.searchParams.get("error") ?? "code 없음"}`);
        return done(new Error(`카카오 동의 실패: ${url.searchParams.get("error") ?? "code 없음"}`));
      }
      page(res, 200, "DevHub: 카카오 로그인 완료. 이 창은 닫아도 됩니다.");
      done(null, c);
    });
    const timer = setTimeout(() => {
      server.close();
      reject(new Error("5분 안에 동의가 끝나지 않아 중단했습니다."));
    }, 300_000);
    server.on("error", (e) => reject(new Error(`포트 ${port}을 열지 못했습니다 (${e.code ?? e.message}). --port 로 다른 포트를 주고, 같은 주소를 Redirect URI에 등록하세요.`)));
    server.listen(port, "127.0.0.1", () => {
      console.log(`카카오 개발자 콘솔의 Redirect URI에 이 주소가 등록돼 있어야 합니다:\n  ${redirect}\n`);
      console.log(`브라우저에서 아래 주소를 열고 "카카오톡 메시지 전송"에 동의하세요:\n  ${authorize}\n`);
    });
  });

  const body = new URLSearchParams({ grant_type: "authorization_code", client_id: restKey, redirect_uri: redirect, code });
  const secret = process.env.NOTIFY_KAKAO_CLIENT_SECRET?.trim();
  if (secret) body.set("client_secret", secret);
  const res = await fetch("https://kauth.kakao.com/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded;charset=utf-8" }, body });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.access_token || !json.refresh_token) throw new Error(`토큰 발급 실패 (${res.status}): ${json.error_description ?? json.error ?? "응답에 토큰이 없습니다"}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ access_token: json.access_token, refresh_token: json.refresh_token, expires_at: Date.now() + Math.max(60, (json.expires_in ?? 21600) - 300) * 1000 }, null, 2), { encoding: "utf8", mode: 0o600 });
  console.log(`저장했습니다: ${file}\n러너에 NOTIFY_KAKAO_REST_KEY 를 넣고 다시 시작한 뒤 devhubctl notify test 로 확인하세요.`);
}

function usage() {
  return fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("*/")[0].replace(/^#!.*\r?\n/, "").replace(/^\/\*\*?\s?/, "").replace(/^ \* ?/gm, "");
}

async function main() {
  if (["help", "--help", "-h"].includes(process.argv[2]) || (process.argv[2] !== "claude" && process.argv.slice(2).some((a) => a === "--help" || a === "-h"))) {
    return console.log(usage());
  }
  // `claude` passes every remaining argument through untouched (e.g. --continue, --resume <id>, -p "...").
  if (process.argv[2] === "claude") {
    const extra = process.argv.slice(3);
    const command = ["claude", ...extra.map(quoteArg)].join(" ");
    const req = {
      preset: "custom",
      command,
      cwd: process.cwd(),
      name: `pc-${path.basename(process.cwd())}`,
      cols: process.stdout.columns || 100,
      rows: process.stdout.rows || 30,
      tags: ["pc"],
    };
    let session;
    try {
      ({ session } = await api("POST", "/sessions", req));
    } catch (e) {
      if (e.info?.code !== "folder_busy") throw e;
      printOverlaps(e.info.overlaps);
      if (!process.stdin.isTTY) throw new Error("겹치는 세션이 있어 시작하지 않았습니다. 기존 세션에 붙으려면: devhubctl attach <id>");
      if (!(await askYesNo("그래도 여기서 새로 시작할까요? [y/N] "))) {
        console.error(`시작하지 않았습니다. 기존 세션에 붙으려면: devhubctl attach ${e.info.overlaps?.[0]?.id ?? "<id>"}`);
        process.exitCode = 1;
        return;
      }
      ({ session } = await api("POST", "/sessions", { ...req, allowOverlap: true }));
    }
    return attachConsole(session.id, { announce: `[devhub] ${session.id} · ${session.cwd} · 폰 대시보드에서도 보입니다 (Ctrl+] 분리)` });
  }
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const [cmd, a1, a2] = positional;
  const asJson = (v) => console.log(JSON.stringify(v, null, 2));
  switch (cmd) {
    case "health": {
      const res = await fetch(`${baseUrl}/runner/health`);
      return asJson(await res.json());
    }
    case "sessions": {
      const { sessions } = await api("GET", "/sessions");
      return flags.json ? asJson(sessions) : printSessions(sessions);
    }
    case "convs": {
      const q = new URLSearchParams();
      if (typeof flags.cwd === "string") q.set("cwd", flags.cwd);
      if (flags.limit) q.set("limit", String(flags.limit));
      const r = await api("GET", `/conversations?${q}`);
      if (flags.json) return asJson(r);
      for (const c of r.conversations) console.log(`${c.agent.padEnd(6)} ${c.id}  ${new Date(c.updatedAt).toLocaleString("ko-KR")}  ${c.cwd}
       ${c.title}${c.lastPrompt && c.lastPrompt !== c.title ? `
       마지막 요청: ${c.lastPrompt}` : ""}`);
      if (!r.conversations.length) console.log("대화가 없습니다");
      return;
    }
    case "takeover": {
      if ((a1 !== "claude" && a1 !== "codex") || !a2) throw new Error("사용법: devhubctl takeover <claude|codex> <대화 id> [--to codex] [--note 덧붙일 말] [--dry]");
      const r = await api("POST", "/takeover", { agent: a1, id: a2, target: typeof flags.to === "string" ? flags.to : undefined, note: typeof flags.note === "string" ? flags.note : undefined, dryRun: !!flags.dry, worktree: !!flags.worktree });
      if (flags.json) return asJson(r);
      console.log(`정리 문서: ${r.plan.file}`);
      console.log(r.plan.resume ? `방식: 같은 AI가 자기 대화를 그대로 이어감 (resume ${r.plan.resume})` : `방식: ${r.plan.preset}가 정리 문서를 읽고 시작`);
      if (r.session) console.log(`세션 시작: ${r.session.id} ${r.session.name}`);
      else if (r.queued) console.log(`대기열에 넣음: ${r.queued.id}`);
      return;
    }
    case "cacao": {
      const st = await api("GET", "/cacao");
      if (flags.json) return asJson(st);
      if (!st.enabled) return console.log(st.problem ? `CaCaoTalk 연결 꺼짐: ${st.problem}` : "CaCaoTalk 연결 꺼짐 (CACAO_* 환경 변수 없음, docs/cacaotalk.md)");
      console.log(`CaCaoTalk ${st.url} · 연결 ${st.connectorId} · ${st.emails.join(", ")}`);
      console.log(`보낸 알림 ${st.sent} · 실패 ${st.failed}${st.lastError ? ` (${st.lastError})` : ""} · 답 기다리는 권한 요청 ${st.open.length}`);
      return;
    }
    case "links":
    case "room":
    case "link":
    case "unlink": {
      if (cmd === "unlink") {
        if (!a1) throw new Error("연결 id 필요 (devhubctl links 로 확인)");
        await api("POST", `/links/${a1}/remove`);
      } else if (cmd === "link" && (a1 === "pause" || a1 === "resume")) {
        if (!a2) throw new Error("연결 id 필요");
        await api("POST", `/links/${a2}/${a1}`);
      } else if (cmd === "room") {
        const members = positional.slice(1);
        if (members.length < 3) throw new Error("devhubctl room <id> <id> <id> [...] [--max 6] [--note 목적]");
        await api("POST", "/links", { members, maxTurns: flags.max ? Number(flags.max) : undefined, note: typeof flags.note === "string" ? flags.note : undefined });
      } else if (cmd === "link") {
        if (!a1 || !a2) throw new Error("devhubctl link <from id> <to id> [--both] [--max 6] [--note 목적] [--send-last]");
        await api("POST", "/links", { from: a1, to: a2, both: !!flags.both, maxTurns: flags.max ? Number(flags.max) : undefined, note: typeof flags.note === "string" ? flags.note : undefined, sendLast: !!flags["send-last"] });
      }
      const [{ links }, { sessions }] = await Promise.all([api("GET", "/links"), api("GET", "/sessions")]);
      if (flags.json) return asJson(links);
      const name = (id) => sessions.find((s) => s.id === id)?.name ?? id;
      const state = { on: "켜짐", paused: "멈춤", ended: "끝" };
      if (!links.length) return console.log("이어진 대화창이 없습니다");
      for (const l of links) {
        console.log(`${l.id}  ${l.members ? `대화방 ${l.members.map((m) => `${name(m)}(${m})`).join(" → ")}` : `${name(l.from)}(${l.from}) ${l.both ? "↔" : "→"} ${name(l.to)}(${l.to})`}  ${state[l.status]} ${l.turns}/${l.maxTurns}${l.endReason ? `  ${l.endReason}` : ""}${l.waiting ? `  ${name(l.waiting)} 기다리는 중` : ""}`);
        const last = l.log[l.log.length - 1];
        if (last) console.log(`    최근(${name(last.from)}): ${String(last.text).split("\n")[0].slice(0, 160)}`);
      }
      return;
    }
    case "create": {
      if (!flags.preset) throw new Error("--preset 필요 (claude-print, claude, codex-exec, codex, shell, custom)");
      let session;
      try {
        ({ session } = await api("POST", "/sessions", {
          preset: flags.preset,
          cwd: flags.cwd,
          prompt: flags.prompt,
          name: flags.name,
          goal: flags.goal ?? flags.prompt,
          policy: flags.policy,
          command: flags.command,
          tags: ["devhubctl"],
          ...(flags["allow-overlap"] ? { allowOverlap: true } : {}),
          ...(flags["no-hooks"] ? { hooks: false } : {}),
        }));
      } catch (e) {
        if (e.info?.code !== "folder_busy") throw e;
        printOverlaps(e.info.overlaps);
        throw new Error("시작하지 않았습니다. 그래도 시작하려면 --allow-overlap을 붙여 다시 실행하세요.");
      }
      return flags.json ? asJson(session) : console.log(`created ${session.id} ${session.name} @ ${session.cwd}`);
    }
    case "send": {
      if (!a1 || a2 === undefined) throw new Error("usage: send <id> <text> [--no-enter]");
      const data = flags["no-enter"] ? a2 : `${a2}\r`;
      await api("POST", `/sessions/${a1}/input`, { data });
      return console.log("sent");
    }
    case "output": {
      if (!a1) throw new Error("usage: output <id> [--lines n]");
      const { lines } = await api("GET", `/sessions/${a1}/output?lines=${Number(flags.lines) || 60}`);
      return console.log(lines.join("\n"));
    }
    case "kill": {
      if (!a1) throw new Error("usage: kill <id>");
      await api("POST", `/sessions/${a1}/kill`);
      return console.log("killed");
    }
    case "wrapup": {
      if (!a1) throw new Error("usage: wrapup <id>");
      const r = await api("POST", `/sessions/${a1}/wrapup`);
      return console.log(r.mode === "asked" ? `기록을 쓰게 했습니다 (${r.file}). 쓰면 닫힙니다.` : "닫았습니다");
    }
    case "workspace": {
      if (!a1) throw new Error("usage: workspace <id>");
      const { info } = await api("GET", `/sessions/${a1}/workspace`);
      if (flags.json) return asJson(info);
      const g = info.git;
      if (!g) return console.log(`${info.cwd}: git 저장소 아님`);
      console.log(`${info.cwd} [${g.branch}] +${g.insertions} -${g.deletions} (ahead ${g.ahead}, behind ${g.behind})`);
      for (const f of g.changed.slice(0, 30)) console.log(`  ${f.status.padEnd(2)} ${f.path}  +${f.insertions} -${f.deletions}`);
      for (const c of g.recentCommits) console.log(`  ${c.sha} ${c.subject} (${c.when})`);
      return;
    }
    case "events": {
      const { events } = await api("GET", `/events?limit=${Number(flags.limit) || 50}`);
      if (flags.json) return asJson(events);
      for (const e of events) console.log(`${new Date(e.ts).toLocaleTimeString()} ${e.level.padEnd(6)} ${e.actor.padEnd(10)} ${e.sessionId ?? "-"}  ${e.message}`);
      return;
    }
    case "chat": {
      if (!a1) throw new Error('usage: chat "지시" [--confirm]');
      const { turn } = await api("POST", "/chat", { text: a1, confirm: Boolean(flags.confirm) });
      for (const act of turn.actions ?? []) console.log(`  [${act.tool}] ${act.result.split("\n")[0].slice(0, 120)}`);
      return console.log(turn.text);
    }
    case "attach": {
      if (!a1) throw new Error("usage: attach <id>");
      return attachConsole(a1, { announce: `[devhub] ${a1}에 붙었습니다 (Ctrl+] 분리)` });
    }
    case "worklog": {
      const { entries } = await api("GET", `/worklog?limit=${Number(flags.limit) || 10}`);
      if (flags.json) return asJson(entries);
      for (const e of entries) {
        console.log(`${e.id}  ${e.name}  [${e.status}${e.exitCode !== null ? ` ${e.exitCode}` : ""}]  ${e.cwd}`);
        console.log(`    ${e.summary}`);
        for (const r of e.reviews ?? []) console.log(`    교차검증 ${r.reviewer}/${r.mode}: ${r.status} ${r.verdict ?? ""} ${r.summary}`);
      }
      return;
    }
    case "review": {
      if (!a1) throw new Error("usage: review <worklog id> [--reviewer auto|codex|claude] [--mode review|challenge] [--wait]");
      const ws = await openWs();
      const reqId = Math.random().toString(36).slice(2, 10);
      ws.send(JSON.stringify({ type: "cross_review", id: a1, reviewer: flags.reviewer ?? "auto", mode: flags.mode ?? "review", reqId }));
      await new Promise((resolve, reject) => {
        let reviewSession = null;
        ws.on("message", (raw) => {
          const m = JSON.parse(String(raw));
          if (m.type === "error" && m.reqId === reqId) return reject(new Error(m.message));
          if (m.type !== "worklog_entry" || m.entry.id !== a1) return;
          const r = m.entry.reviews?.[m.entry.reviews.length - 1];
          if (!r) return;
          if (m.reqId === reqId) {
            reviewSession = r.sessionId;
            console.log(`교차검증 시작: ${r.reviewer} (세션 ${r.sessionId})`);
            if (!flags.wait) return resolve();
            return;
          }
          if (r.sessionId === reviewSession && r.status !== "running") {
            if (flags.json) asJson(r);
            else {
              console.log(`결과: ${r.status} ${r.verdict ?? ""} — ${r.summary}`);
              for (const f of r.findings) console.log(`  [${f.severity}] ${f.file}${f.line ? `:${f.line}` : ""} ${f.issue}${f.fix ? ` → ${f.fix}` : ""}`);
            }
            resolve();
          }
        });
      });
      return ws.close();
    }
    case "fs": {
      const { listing } = await api("GET", `/fs${a1 ? `?path=${encodeURIComponent(a1)}` : ""}`);
      if (flags.json) return asJson(listing);
      console.log(listing.path);
      for (const e of listing.entries) console.log(`  ${e.name}${e.markers.length ? `  [${e.markers.join(", ")}]` : ""}`);
      return;
    }
    case "tunnel": {
      if (a1 === "status" || !a1) return asJson((await api("GET", "/tunnel")).status);
      if (a1 !== "start" && a1 !== "stop") throw new Error("usage: tunnel status|start|stop");
      const ws = await openWs();
      ws.send(JSON.stringify({ type: "tunnel", action: a1, provider: flags.provider }));
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 30_000);
        ws.on("message", (raw) => {
          const m = JSON.parse(String(raw));
          if (m.type !== "tunnel") return;
          const st = m.status;
          if (a1 === "stop" ? st.state === "stopped" : st.url || st.state === "error") {
            console.log(st.url ? `${st.state} ${st.url}` : `${st.state}${st.error ? ` ${st.error}` : ""}`);
            clearTimeout(timer);
            resolve();
          }
        });
      });
      return ws.close();
    }
    case "notify": {
      if (a1 === "status" || !a1) {
        const st = await api("GET", "/notify");
        if (flags.json) return asJson(st);
        console.log(st.channels.length ? `채널: ${st.channels.join(", ")}` : "채널: 없음 (docs/notify.md 참고)");
        console.log(`보내는 일: ${st.events.join(", ")}`);
        console.log(st.digestMin > 0 ? `진행 상황 요약: ${st.digestMin}분마다(실행 중인 세션이 있을 때)` : "진행 상황 요약: 꺼짐");
        return;
      }
      if (a1 !== "test" && a1 !== "now" && a1 !== "briefing") throw new Error("usage: notify status|test|now|briefing");
      const res = await api("POST", a1 === "test" ? "/notify/test" : a1 === "briefing" ? "/notify/briefing" : "/notify/digest");
      if (a1 === "now" && res.sent === false) return console.log("실행 중인 세션이 없어 보내지 않았습니다.");
      if (a1 === "briefing" && res.sent === false) return console.log("최근 24시간 인계 기록이 없어 보내지 않았습니다.");
      for (const r of res.results) console.log(`${r.channel}: ${r.ok ? "보냄" : `실패 (${r.error})`}`);
      if (res.results.some((r) => !r.ok)) process.exitCode = 1;
      return;
    }
    case "handoff": {
      const sub = a1 === "init" || a1 === "list" || a1 === "compact" ? a1 : "list";
      const folder = path.resolve((a1 === sub ? a2 : a1) || process.cwd());
      if (sub === "init") {
        const { projects } = await api("POST", "/handoffs/init", { cwd: folder });
        return console.log(`인계 기록을 시작했습니다: ${projects[0]?.root ?? folder}
.devhub 폴더를 커밋하면 팀원의 세션도 같은 기록을 읽고 남깁니다.`);
      }
      if (sub === "compact") {
        const r = await api("POST", "/handoffs/compact", { cwd: folder, ...(flags.days ? { days: Number(flags.days) } : {}) });
        return console.log(r.folded ? `기록 ${r.folded}건을 하나로 묶었습니다.` : "묶을 만큼 오래된 기록이 없습니다(2건 이상 필요).");
      }
      const { projects } = await api("GET", `/handoffs?cwd=${encodeURIComponent(folder)}`);
      if (flags.json) return asJson(projects);
      if (!projects.length) return console.log("이 폴더에는 인계 기록이 없습니다. devhubctl handoff init 으로 시작하세요.");
      for (const h of projects[0].entries.slice(0, Number(flags.limit) || 10)) {
        console.log(`${new Date(h.at).toISOString().slice(0, 10)}  ${h.author}  ${h.title}${h.folder ? `  (${h.folder})` : ""}`);
        for (const n of h.next) console.log(`    남은 일: ${n}`);
      }
      return;
    }
    case "queue": {
      if (a1 === "cancel") {
        if (!a2) throw new Error("usage: queue cancel <id>");
        await api("POST", `/queue/${a2}/cancel`);
        return console.log(`대기열에서 뺐습니다: ${a2}`);
      }
      const q = await api("GET", "/queue");
      if (flags.json) return asJson(q);
      console.log(`실행 중 ${q.running}/${q.max} · 대기 ${q.jobs.length}`);
      for (const j of q.jobs) console.log(`${j.id}  ${j.req.name || j.req.goal || j.req.preset}  ${j.req.cwd ?? ""}${j.waiting ? `  (${j.waiting})` : ""}`);
      return;
    }
    case "report": {
      const cwd = path.resolve(a1 ?? process.cwd());
      const paths = typeof flags.paths === "string" ? flags.paths.split(",").map((x) => x.trim()).filter(Boolean) : undefined;
      console.error("총괄 AI가 저장소와 대조하고 보고서를 쓰는 중…");
      const { report: r } = await api("POST", "/reports", { cwd, paths, title: flags.title, note: flags.note });
      if (flags.json) return asJson(r);
      console.log(`${r.id}  ${r.title}\n파일 ${r.files.length}개 +${r.insertions} −${r.deletions} · ${r.risk} · 동의 ${r.requiredApprovals}명 필요`);
      for (const f of r.findings) console.log(`  [${f.level}] ${f.text}${f.file ? ` (${f.file})` : ""}`);
      return console.log(`보고서: ${path.join(cwd, ".devhub", "reports", r.id, "index.html")}`);
    }
    case "reports": {
      const cwd = path.resolve(a1 ?? process.cwd());
      const { reports } = await api("GET", `/reports?cwd=${encodeURIComponent(cwd)}`);
      if (flags.json) return asJson(reports);
      for (const r of reports) console.log(`${r.id}  [${r.status}/${r.risk}]  ${r.title}  · ${r.author} · 파일 ${r.files.length}개`);
      return;
    }
    case "approve":
    case "reject":
    case "comment": {
      if (!a1) throw new Error(`usage: ${cmd} <보고서 id> [폴더] --note ...`);
      const cwd = path.resolve(a2 ?? process.cwd());
      const { report: r } = await api("POST", `/reports/${a1}/review`, { cwd, verdict: cmd, note: typeof flags.note === "string" ? flags.note : "" });
      return console.log(`${r.title}: ${r.status}`);
    }
    case "commit": {
      if (!a1) throw new Error("usage: commit <보고서 id> [폴더]");
      const cwd = path.resolve(a2 ?? process.cwd());
      const { report: r } = await api("POST", `/reports/${a1}/commit`, { cwd, message: typeof flags.message === "string" ? flags.message : undefined });
      return console.log(`커밋했습니다 ${r.committed.sha.slice(0, 10)}: ${r.title}`);
    }
    case "snapshot": {
      const cwd = path.resolve(a1 ?? process.cwd());
      const paths = typeof flags.paths === "string" ? flags.paths.split(",").map((x) => x.trim()).filter(Boolean) : undefined;
      const { snapshot: s } = await api("POST", "/snapshots", { cwd, paths, message: typeof flags.message === "string" ? flags.message : undefined });
      return console.log(`임시 저장 ${s.id} (${s.commit.slice(0, 10)}) · 파일 ${s.paths.length}개`);
    }
    case "snapshots": {
      const cwd = path.resolve(a1 ?? process.cwd());
      const { snapshots } = await api("GET", `/snapshots?cwd=${encodeURIComponent(cwd)}`);
      for (const s of snapshots) console.log(`${s.id}  ${s.commit.slice(0, 10)}  ${new Date(s.at).toISOString().slice(0, 16)}  ${s.author}  ${s.message}`);
      return;
    }
    case "control": {
      const { overview: o, digest } = await api("GET", "/control");
      if (flags.json) return asJson(o);
      console.log(`${o.frozen ? `전체 멈춤(${o.reason ?? ""}) · ` : ""}실행 ${o.sessions.running} · 기다림 ${o.sessions.waiting} · 오류 ${o.sessions.error} · 오늘 $${o.todayCostUsd}${o.dailyBudgetUsd !== null ? `/$${o.dailyBudgetUsd}` : ""}`);
      for (const a of o.actions) console.log(`  [${a.level}] ${a.text}`);
      return console.log(`\n${digest}`);
    }
    case "freeze":
      await api("POST", "/control/freeze", { reason: typeof flags.reason === "string" ? flags.reason : "" });
      return console.log("전체 멈춤했습니다. 다시 시작: devhubctl resume");
    case "resume":
      await api("POST", "/control/resume", {});
      return console.log("다시 시작했습니다");
    case "digest": {
      const { text } = await api("POST", "/control/digest", { send: flags.send === true });
      return console.log(text);
    }
    case "usage": {
      if (flags.week || flags.window) {
        const { usage: u } = await api("POST", "/usage/calibrate", { weekPercent: flags.week ? Number(flags.week) : null, windowPercent: flags.window ? Number(flags.window) : null });
        console.log(`보정: 주간 한도 ≈ $${u.limits.weekUsd ?? "-"}, 5시간 ≈ $${u.limits.windowUsd ?? "-"}`);
      }
      const { usage: u } = await api("GET", "/usage");
      if (flags.json) return asJson(u);
      console.log(`5시간 $${u.window.costUsd.toFixed(2)}${u.window.percent !== null ? ` (${u.window.percent}%)` : ""} · 주간 $${u.week.costUsd.toFixed(2)}${u.week.percent !== null ? ` (${u.week.percent}%, 예상 ${u.week.projectedPercent ?? "-"}%)` : ""} · 오늘 $${u.today.costUsd.toFixed(2)} · 이번 달 $${u.month.costUsd.toFixed(2)}`);
      for (const p of u.byProject.slice(0, 6)) console.log(`  ${p.name.padEnd(24)} 이번 주 $${p.week.costUsd.toFixed(2)}  이번 달 $${p.month.costUsd.toFixed(2)}`);
      for (const t of u.tips) console.log(`- ${t.text}`);
      return;
    }
    case "ask": {
      const q = positional.slice(1).join(" ").trim();
      if (!q) throw new Error('사용법: devhubctl ask "질문" [--cwd 폴더]');
      const r = await api("POST", "/knowledge/ask", { cwd: path.resolve(typeof flags.cwd === "string" ? flags.cwd : process.cwd()), question: q });
      console.log(r.answer);
      console.log(`\n근거:\n${r.hits.slice(0, 6).map((h, i) => `[${i + 1}] ${h.kind} · ${h.ref} · ${h.title}`).join("\n")}`);
      return;
    }
    case "minutes": {
      const cwd = path.resolve(typeof flags.cwd === "string" ? flags.cwd : process.cwd());
      const from = typeof flags.debate === "string" ? "debate" : flags.crew ? "crew" : "text";
      const text = from === "text" ? fs.readFileSync(typeof flags.file === "string" ? flags.file : 0, "utf8") : "";
      const { minutes: m } = await api("POST", "/minutes", { cwd, from, ref: flags.debate, text, title: flags.title });
      console.log(`${m.id}  ${m.title}\n결정: ${m.decisions.join(" / ") || "없음"}\n할 일: ${m.actions.map((x) => x.text + (x.owner ? `(${x.owner})` : "")).join(" / ") || "없음"}\n남은 질문: ${m.questions.join(" / ") || "없음"}`);
      return;
    }
    case "mcp":
      // The server reads stdin until the client closes it.
      await import("./devhub-mcp.mjs");
      return;
    case "kakao": {
      if (a1 !== "login") throw new Error("usage: kakao login [--port 7341]");
      return kakaoLogin(flags);
    }
    default:
      if (cmd) console.error(`devhubctl: 모르는 명령 "${cmd}"`);
      console.log(usage());
      process.exitCode = cmd ? 1 : 0;
  }
}

main().catch((e) => {
  console.error(`devhubctl: ${e.message}`);
  process.exitCode = 1;
});
