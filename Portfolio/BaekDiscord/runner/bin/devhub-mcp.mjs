#!/usr/bin/env node
/**
 * devhub-mcp — an MCP server (stdio) that lets any MCP client join a DevHub crew board:
 * Claude Desktop, Claude Code, Cursor, Gemini CLI, Codex and other tools read who is doing what,
 * take a task whose turn has come, share progress notes, report results, and read team memory.
 *
 *   claude mcp add devhub -- node <repo>/runner/bin/devhub-mcp.mjs
 *   (Claude Desktop / Cursor: command "node", args ["<repo>/runner/bin/devhub-mcp.mjs"])
 *
 * Connection: DEVHUB_RUNNER_URL (default http://127.0.0.1:7331), DEVHUB_RUNNER_TOKEN (or runner/.runner-token).
 * Messages are newline-delimited JSON-RPC 2.0 on stdin/stdout; logs go to stderr only.
 */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const baseUrl = (process.env.DEVHUB_RUNNER_URL ?? "http://127.0.0.1:7331").replace(/\/$/, "");
const SUPPORTED = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
let clientName = "MCP";

function token() {
  if (process.env.DEVHUB_RUNNER_TOKEN) return process.env.DEVHUB_RUNNER_TOKEN;
  if (process.env.RUNNER_TOKEN) return process.env.RUNNER_TOKEN;
  try {
    return fs.readFileSync(path.join(here, "..", ".runner-token"), "utf8").trim();
  } catch {
    return "";
  }
}

async function api(method, route, body) {
  const res = await fetch(`${baseUrl}/runner${route}`, {
    method,
    headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? `${res.status} ${res.statusText}`);
  return json;
}

const ROLE = { code: "코드", test: "테스트", review: "검토", research: "조사", plan: "계획", docs: "문서", summarize: "요약", triage: "분류" };

function boardText(b, members) {
  const name = (id) => members.find((m) => m.id === id)?.name ?? id ?? "담당 없음";
  const lines = [`# ${b.name} — ${b.goal}`, `root: ${b.root}`, `추정 $${b.estUsd} · 쓴 $${b.spentUsd} · 모두 강한 모델이면 $${b.estTopUsd}`];
  for (const t of b.tasks) {
    lines.push(`- ${t.id} [${t.status}${b.ready.includes(t.id) ? ", 차례" : ""}] ${ROLE[t.role] ?? t.role} · ${t.title} → ${name(t.by ?? t.assignee)}`);
    if (b.ready.includes(t.id)) lines.push(`  할 일: ${t.detail.slice(0, 400)}${t.done ? ` / 완료 기준: ${t.done}` : ""}`);
    if (t.result) lines.push(`  결과: ${t.result.split("\n").slice(0, 3).join(" ").slice(0, 300)}`);
    for (const n of t.notes.slice(-3)) lines.push(`  메모(${n.who}): ${n.text.slice(0, 200)}`);
  }
  return lines.join("\n");
}

const str = { type: "string" };
const TOOLS = [
  { name: "devhub_board", description: "DevHub 작업반 작업판 보기: 프로젝트 목표, 작업마다 역할·담당 AI·상태·결과·메모, 차례가 온 작업의 할 일. 작업을 맡기 전에 먼저 보세요.", inputSchema: { type: "object", properties: { cwd: { ...str, description: "프로젝트 폴더(생략하면 작업판이 있는 모든 프로젝트)" } } } },
  { name: "devhub_claim", description: "차례가 온 작업을 내가 맡기. 맡은 뒤 그 작업의 할 일만 하고, devhub_finish로 결과를 남기세요.", inputSchema: { type: "object", properties: { root: str, task: str }, required: ["root", "task"] } },
  { name: "devhub_note", description: "작업에 진행 상황이나 발견한 것을 메모로 남겨 다른 AI와 사람이 보게 하기.", inputSchema: { type: "object", properties: { root: str, task: str, text: str }, required: ["root", "task", "text"] } },
  { name: "devhub_finish", description: "내가 맡은 작업을 끝내고 결과를 남기기. 결과는 다음 작업을 맡는 AI에게 그대로 전해집니다.", inputSchema: { type: "object", properties: { root: str, task: str, result: str, ok: { type: "boolean", description: "성공이면 true(기본)" } }, required: ["root", "task", "result"] } },
  { name: "devhub_plan", description: "목표를 작업으로 나누고 역할마다 가장 싼 적합한 AI에 배정(약 1분 걸림). 사람이 원할 때만.", inputSchema: { type: "object", properties: { root: str, goal: str }, required: ["root", "goal"] } },
  { name: "devhub_memory", description: "프로젝트 팀 기억 보기: 팀이 확정한 결정·사실·규칙·용어(지켜야 함)와 확인을 기다리는 제안.", inputSchema: { type: "object", properties: { cwd: str }, required: ["cwd"] } },
  { name: "devhub_remember", description: "팀 기억으로 제안(다른 사람이 확인해야 확정). 앞으로 모든 AI가 알아야 할 규칙·사실만.", inputSchema: { type: "object", properties: { root: str, text: str, kind: { type: "string", enum: ["rule", "fact", "term", "decision"] }, topic: str }, required: ["root", "text"] } },
  { name: "devhub_sessions", description: "DevHub가 돌리는 세션(Claude Code·Codex 등) 목록과 상태.", inputSchema: { type: "object", properties: {} } },
];

async function callTool(name, a) {
  switch (name) {
    case "devhub_board": {
      const r = await api("GET", `/crew${a.cwd ? `?cwd=${encodeURIComponent(a.cwd)}` : ""}`);
      const boards = r.boards.filter((b) => b.goal);
      if (!boards.length) return "작업판이 없습니다. 관제 화면의 작업반 카드나 devhub_plan으로 목표를 나누세요.";
      const avail = r.members.filter((m) => m.available).map((m) => m.name).join(", ");
      return `${boards.map((b) => boardText(b, r.members)).join("\n\n")}\n\n참여 가능: ${avail}, 그리고 MCP로 들어온 도구`;
    }
    case "devhub_claim": {
      const r = await api("POST", `/crew/tasks/${encodeURIComponent(a.task)}/claim`, { root: a.root, who: clientName });
      const t = r.board.tasks.find((x) => x.id === a.task);
      return `맡음(${clientName}): ${t.title}\n할 일: ${t.detail}\n완료 기준: ${t.done || "-"}\n끝나면 devhub_finish로 결과를 남기세요.`;
    }
    case "devhub_note":
      await api("POST", `/crew/tasks/${encodeURIComponent(a.task)}/note`, { root: a.root, who: clientName, text: a.text });
      return "메모를 남겼습니다";
    case "devhub_finish":
      await api("POST", `/crew/tasks/${encodeURIComponent(a.task)}/finish`, { root: a.root, who: clientName, text: a.result, ok: a.ok !== false });
      return "결과를 남겼습니다. 다음 작업이 준비되면 담당에게 갑니다.";
    case "devhub_plan":
      await api("POST", "/crew/plan", { root: a.root, goal: a.goal });
      return "목표를 나누는 중입니다. 1분쯤 뒤 devhub_board로 보세요.";
    case "devhub_memory": {
      const r = await api("GET", `/pm?cwd=${encodeURIComponent(a.cwd)}`);
      const p = r.projects[0];
      if (!p) return "PM(방향 문서)이 없는 프로젝트라 팀 기억이 없습니다";
      const live = p.memory.filter((m) => m.state === "confirmed").map((m) => `- [${m.kind}] ${m.topic ? `${m.topic}: ` : ""}${m.text}`);
      const wait = p.memory.filter((m) => m.state === "proposed").map((m) => `- (확인 기다림) ${m.text}`);
      return [`# ${p.name} 팀 기억`, ...(live.length ? live : ["(확정된 것 없음)"]), ...wait].join("\n");
    }
    case "devhub_remember": {
      const r = await api("POST", "/pm/memory", { root: a.root, text: a.text, kind: a.kind, topic: a.topic, source: `MCP · ${clientName}` });
      return `제안했습니다. 다른 사람이 확인하면 확정됩니다 (${r.project.name})`;
    }
    case "devhub_sessions": {
      const r = await api("GET", "/sessions");
      return r.sessions.map((s) => `- ${s.id} ${s.name} · ${s.preset} · ${s.status}/${s.state} · ${s.cwd}`).join("\n") || "세션 없음";
    }
    default:
      throw new Error(`모르는 도구: ${name}`);
  }
}

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function handle(msg) {
  const { id, method, params } = msg;
  const reply = (result) => id !== undefined && send({ jsonrpc: "2.0", id, result });
  const error = (code, message) => id !== undefined && send({ jsonrpc: "2.0", id, error: { code, message } });
  switch (method) {
    case "initialize": {
      clientName = String(params?.clientInfo?.name ?? "MCP").slice(0, 40);
      const asked = params?.protocolVersion;
      return reply({ protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[1], capabilities: { tools: { listChanged: false } }, serverInfo: { name: "devhub", version: "0.1.0" }, instructions: "DevHub 작업반: 여러 AI가 한 프로젝트를 나눠 맡습니다. devhub_board로 차례가 온 작업을 보고, 맡을 때는 devhub_claim, 진행은 devhub_note, 끝나면 devhub_finish. 팀 기억(devhub_memory)의 확정 항목은 지키세요." });
    }
    case "notifications/initialized":
    case "notifications/cancelled":
      return;
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: TOOLS });
    case "tools/call":
      try {
        const text = await callTool(params?.name, params?.arguments ?? {});
        return reply({ content: [{ type: "text", text }] });
      } catch (e) {
        // A tool failure is a result the model can read and act on, not a protocol error.
        return reply({ content: [{ type: "text", text: `오류: ${e.message}` }], isError: true });
      }
    default:
      if (method?.startsWith("notifications/")) return;
      return error(-32601, `method not found: ${method}`);
  }
}

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
  }
  void handle(msg).catch((e) => process.stderr.write(`[devhub-mcp] ${e.message}\n`));
});
