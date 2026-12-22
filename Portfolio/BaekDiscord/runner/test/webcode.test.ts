import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RunnerConfig } from "../src/config.js";
import type { WebCodeOpen, WebProposal, WebSeen } from "../src/protocol.js";
import { createRunnerServer } from "../src/server.js";
import { webName } from "../src/webcode.js";

const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "devhub-webcode-srv-")));
const repo = path.join(scratch, "mono");
const shop = path.join(repo, "shop");
const other = path.join(repo, "other");
const put = (f: string, t: string) => {
  fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
  fs.writeFileSync(path.join(repo, f), t);
};
const git = (...a: string[]) => execFileSync("git", a, { cwd: repo, encoding: "utf8" });
const TOKEN = `ghp_${"a1B2".repeat(9)}`;

const config: RunnerConfig = {
  host: "127.0.0.1", port: 0, tunnelPort: 0, tunnelIdleMs: 3_600_000, tunnelMaxMs: 0, token: "test-token", cwdRoot: scratch, maxSessions: 2, historyBytes: 65536,
  compileTimeoutMs: 20_000, runTimeoutMaxMs: 30_000, outputCapBytes: 65536, allowedOrigins: [], webProxy: null, dashboardPath: "/control", hooks: false, dataDir: path.join(scratch, ".data"),
  notify: { webhook: null, telegramToken: null, telegramChatId: null, kakaoRestKey: null, kakaoClientSecret: null, kakaoTokenFile: path.join(scratch, "kakao.json"), digestMin: 0, events: [], linkUrl: null },
  supervisor: { enabled: false, defaultPolicy: "assist", intervalMs: 100_000, brain: "heuristic", brainModel: null, apiKey: null, cliTimeoutMs: 1000, notifyWebhook: null },
};

describe("a web AI on the connector reads opened code and proposes changes", () => {
  let runner: ReturnType<typeof createRunnerServer>;
  let base = "";
  let key = "";
  let sid = "";
  const auth = { authorization: "Bearer test-token", "content-type": "application/json" };
  const post = async (route: string, body: unknown) => {
    const r = await fetch(`${base}/runner${route}`, { method: "POST", headers: auth, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  const state = async () => (await (await fetch(`${base}/runner/webcode`, { headers: auth })).json()) as { open: WebCodeOpen[]; proposals: WebProposal[]; seen: WebSeen[] };
  const rpc = async (method: string, params: unknown) => {
    const r = await fetch(`${base}${key}`, { method: "POST", headers: { "content-type": "application/json", ...(sid ? { "mcp-session-id": sid } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    sid = r.headers.get("mcp-session-id") ?? sid;
    return ((await r.json()) as any).result;
  };
  const tool = async (name: string, args: unknown) => {
    const r = await rpc("tools/call", { name, arguments: args });
    return { text: r.content[0].text as string, error: r.isError === true };
  };

  beforeAll(async () => {
    fs.mkdirSync(repo, { recursive: true });
    git("init", "-q");
    git("config", "user.name", "tester");
    git("config", "user.email", "t@example.invalid");
    git("config", "core.autocrlf", "false");
    put("shop/src/calc.js", "export const add = (a, b) => a + b;\r\nexport const mul = (a, b) => a * b;\r\n");
    put("shop/src/key.js", `const t = "${TOKEN}";\nexport const x = 1;\n`);
    put("shop/README.md", "# shop\n");
    put("shop/credentials.json", "{}\n");
    put("shop/.gitignore", "local.txt\n");
    put("shop/local.txt", "mul private\n");
    put("other/a.js", "mul\n");
    git("add", "-A");
    git("commit", "-qm", "init");
    runner = createRunnerServer(config);
    base = `http://127.0.0.1:${await runner.listen()}`;
    key = (await post("/mcp/key", {})).body.path;
    await rpc("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "Anthropic/ClaudeAI" }, capabilities: {} });
  });
  afterAll(async () => {
    await runner.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  });

  it("is closed until a person opens a project, and never opens the folder of all projects", async () => {
    expect((await tool("devhub_code_read", { paths: ["src/calc.js"] })).text).toContain("열린 프로젝트가 없습니다");
    expect((await post("/webcode/open", { root: scratch, open: true })).status).toBe(400);
    expect((await post("/webcode/open", { root: shop, open: true, edit: false })).status).toBe(200);
    expect((await tool("devhub_code_propose", { title: "x", changes: [{ path: "README.md", content: "y" }] })).text).toContain("읽기만 열려");
    await post("/webcode/open", { root: shop, open: true, edit: true });
    expect((await tool("devhub_code_files", { cwd: other })).text).toContain("열려 있지 않습니다");
  });

  it("shows only what git knows, inside the project, with secrets masked", async () => {
    const list = (await tool("devhub_code_files", {})).text;
    expect(list).toContain("src/calc.js");
    expect(list).not.toMatch(/credentials|local\.txt|other/);
    const found = (await tool("devhub_code_search", { query: "MUL" })).text;
    expect(found).toContain("src/calc.js:2:");
    expect(found).not.toMatch(/local\.txt|a\.js/);
    expect((await tool("devhub_code_read", { paths: ["src/calc.js"], start: 2, end: 2 })).text).toBe("=== src/calc.js · 2~2줄 / 전체 3줄\nexport const mul = (a, b) => a * b;");
    const many = (await tool("devhub_code_read", { paths: ["src/key.js", "credentials.json", "local.txt", "../other/a.js", ".git/config"] })).text;
    expect(many).toContain("[REDACTED]");
    expect(many).not.toContain(TOKEN);
    expect(many.match(/못 읽음/g)).toHaveLength(4);
  });

  it("follows no link out of the project", async () => {
    fs.symlinkSync(other, path.join(shop, "out"), "junction");
    expect((await tool("devhub_code_read", { paths: ["out/a.js"] })).text).toContain("밖으로 이어진");
    expect((await tool("devhub_code_propose", { title: "밖", changes: [{ path: "out/new.js", content: "x" }] })).text).toContain("밖으로 이어진");
    fs.rmSync(path.join(shop, "out"));
  });

  it("takes a proposal whole or not at all, and only a person applies it", async () => {
    const half = await tool("devhub_code_propose", { title: "반만 맞음", changes: [{ path: "README.md", content: "# 새 글\n" }, { path: "src/calc.js", old: "없는 글", new: "x" }] });
    expect(half.error).toBe(true);
    expect(half.text).toContain("똑같은 글이 파일에 없습니다");
    expect((await state()).proposals).toHaveLength(0);

    const said = await tool("devhub_code_propose", {
      title: "div 넣기",
      why: "나눗셈이 없음",
      changes: [
        { path: "src/calc.js", old: "export const mul = (a, b) => a * b;\n", new: "export const mul = (a, b) => a * b;\nexport const div = (a, b) => a / b;\n" },
        { path: "src/new.js", content: "export {};\n" },
        { path: "README.md", remove: true },
      ],
    });
    expect(said.text).toContain("src/calc.js +1 −0");
    const p = (await state()).proposals[0];
    expect(p).toMatchObject({ who: "claude.ai", state: "waiting", title: "div 넣기" });
    expect(p.files.map((f) => f.kind)).toEqual(["change", "new", "remove"]);
    expect(p.files[0].diff).toContain("+export const div");
    expect(fs.readFileSync(path.join(shop, "src/calc.js"), "utf8")).not.toContain("div");
    const asks = (await (await fetch(`${base}/runner/asks`, { headers: auth })).json()) as { asks: Array<{ title: string; state: string }> };
    expect(asks.asks[0]).toMatchObject({ title: "고침 보기: div 넣기", state: "open" });
    // The MCP side cannot reach what a person does.
    expect((await fetch(`${base}/runner/webcode/apply`, { method: "POST", headers: { ...auth, "x-devhub-via": "mcp" }, body: JSON.stringify({ id: p.id }) })).status).toBe(400);

    const waiting = tool("devhub_code_status", { id: p.id, wait: 10 });
    const done = await post("/webcode/apply", { id: p.id });
    expect(done.status).toBe(200);
    expect((await waiting).text).toContain("적용됐습니다");
    const calc = fs.readFileSync(path.join(shop, "src/calc.js"), "utf8");
    expect(calc).toContain("export const div = (a, b) => a / b;\r\n");
    expect(calc.replace(/\r\n/g, "")).not.toContain("\n");
    expect(fs.existsSync(path.join(shop, "README.md"))).toBe(false);
    expect(done.body.proposal.report).toBeTruthy();
    expect((await post("/webcode/apply", { id: p.id })).status).toBe(400);
  });

  it("refuses a proposal whose file changed since, and gives the reason back when sent back", async () => {
    await tool("devhub_code_propose", { title: "add 고치기", changes: [{ path: "src/calc.js", old: "a + b", new: "b + a" }] });
    const p = (await state()).proposals.at(-1)!;
    fs.appendFileSync(path.join(shop, "src/calc.js"), "// 사람이 고침\r\n");
    const r = await post("/webcode/apply", { id: p.id });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain("제안한 뒤에 파일이 바뀌었습니다");
    await post("/webcode/decline", { id: p.id, note: "순서는 그대로 두세요" });
    expect((await tool("devhub_code_status", { id: p.id })).text).toContain("이유: 순서는 그대로 두세요");
  });

  it("runs the project's check after an apply and gives the web AI the result", async () => {
    put("shop/.devhub/check.json", '{"command": "node check.mjs"}');
    put("shop/check.mjs", "import fs from 'node:fs';\nif (fs.readFileSync('src/calc.js', 'utf8').includes('BUG')) { console.error('calc broke at line 2'); process.exit(1); }\nconsole.log('all good');\n");
    const propose = async (title: string, changes: unknown[]) => {
      await tool("devhub_code_propose", { title, changes });
      return (await state()).proposals.at(-1)!;
    };
    const broken = await propose("버그 넣기", [{ path: "src/calc.js", old: "a * b", new: "a * b /* BUG */" }]);
    expect((await post("/webcode/apply", { id: broken.id })).status).toBe(200);
    const failed = (await tool("devhub_code_status", { id: broken.id, wait: 40 })).text;
    expect(failed).toContain("시험: node check.mjs → 실패");
    expect(failed).toContain("calc broke at line 2");
    expect(failed).toContain("고침을 다시 내세요");
    const fixed = await propose("버그 빼기", [{ path: "src/calc.js", old: " /* BUG */", new: "" }]);
    await post("/webcode/apply", { id: fixed.id });
    expect((await tool("devhub_code_status", { id: fixed.id, wait: 40 })).text).toContain("시험: node check.mjs → 통과");
    // A change to where the command comes from is held back until a person runs it.
    const pkg = await propose("package.json 추가", [{ path: "package.json", content: '{"scripts":{"test":"node check.mjs"}}\n' }]);
    await post("/webcode/apply", { id: pkg.id });
    expect((await tool("devhub_code_status", { id: pkg.id })).text).toContain("시험: 돌리지 않음");
    expect((await fetch(`${base}/runner/webcode/check`, { method: "POST", headers: { ...auth, "x-devhub-via": "mcp" }, body: JSON.stringify({ id: pkg.id }) })).status).toBe(400);
    expect((await post("/webcode/check", { id: pkg.id })).status).toBe(200);
    expect((await tool("devhub_code_status", { id: pkg.id, wait: 40 })).text).toContain("→ 통과");
  }, 120_000);

  it("marks the tools that only look, and shows the person what the web AI did", async () => {
    const { tools } = (await rpc("tools/list", {})) as { tools: Array<{ name: string; annotations: { readOnlyHint: boolean } }> };
    const hint = (n: string) => tools.find((t) => t.name === n)!.annotations.readOnlyHint;
    expect([hint("devhub_code_read"), hint("devhub_code_propose")]).toEqual([true, false]);
    const seen = (await state()).seen;
    expect(seen.every((s) => s.who === "claude.ai")).toBe(true);
    expect(seen.map((s) => s.what)).toContain("고침을 냄: div 넣기");
    expect(["openai-mcp", "claude-code", "Cursor"].map(webName)).toEqual(["ChatGPT", "claude-code", "Cursor"]);
  });
});
