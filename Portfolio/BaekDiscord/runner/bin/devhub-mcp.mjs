#!/usr/bin/env node
/**
 * devhub-mcp — the stdio side of DevHub's MCP server, for clients that start a local command:
 * Claude Code, Claude Desktop, Cursor, Gemini CLI, Codex. Each line it reads is posted to the
 * runner's Streamable HTTP endpoint (`/runner/mcp`, implemented in src/mcp.ts) and the answer is
 * written back, so stdio and remote clients get the same tools.
 *
 *   claude mcp add devhub -- node <repo>/runner/bin/devhub-mcp.mjs
 *   (Claude Desktop / Cursor: command "node", args ["<repo>/runner/bin/devhub-mcp.mjs"])
 *
 * Clients that speak HTTP can skip this and use the URL directly (docs/crew.md).
 * Connection: DEVHUB_RUNNER_URL (default http://127.0.0.1:7331), DEVHUB_RUNNER_TOKEN (or runner/.runner-token).
 * Messages are newline-delimited JSON-RPC 2.0 on stdin/stdout; logs go to stderr only.
 */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const baseUrl = (process.env.DEVHUB_RUNNER_URL ?? "http://127.0.0.1:7331").replace(/\/$/, "");
let sessionId = null;

function token() {
  if (process.env.DEVHUB_RUNNER_TOKEN) return process.env.DEVHUB_RUNNER_TOKEN;
  if (process.env.RUNNER_TOKEN) return process.env.RUNNER_TOKEN;
  try {
    return fs.readFileSync(path.join(here, "..", ".runner-token"), "utf8").trim();
  } catch {
    return "";
  }
}

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function forward(msg) {
  const headers = { authorization: `Bearer ${token()}`, "content-type": "application/json", accept: "application/json, text/event-stream" };
  if (sessionId) headers["mcp-session-id"] = sessionId;
  let res;
  try {
    res = await fetch(`${baseUrl}/runner/mcp`, { method: "POST", headers, body: JSON.stringify(msg) });
  } catch (e) {
    if (msg.id !== undefined) send({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: `DevHub 러너에 연결하지 못했습니다 (${baseUrl}): ${e.message}` } });
    return;
  }
  const sid = res.headers.get("mcp-session-id");
  if (sid) sessionId = sid;
  if (res.status === 202) return;
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  if (res.ok && body) return Array.isArray(body) ? body.forEach(send) : send(body);
  if (msg.id !== undefined) send({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: `DevHub 러너가 ${res.status}로 답했습니다: ${body?.message ?? body?.error ?? text.slice(0, 200)}` } });
}

// One message at a time, in order: initialize must land before the session id is used.
let chain = Promise.resolve();
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
  }
  chain = chain.then(() => forward(msg)).catch((e) => process.stderr.write(`[devhub-mcp] ${e.message}\n`));
});
