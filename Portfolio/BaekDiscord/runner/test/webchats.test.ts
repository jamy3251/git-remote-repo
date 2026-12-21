import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RunnerConfig } from "../src/config.js";
import type { WebChat } from "../src/protocol.js";
import { createRunnerServer } from "../src/server.js";
import { chatBrief, parseExport, parsePaste } from "../src/webchats.js";

const KEY = `sk-ant-api03-${"x".repeat(40)}`;
const claudeExport = [
  { uuid: "c-1", name: "장바구니 할인 설계", created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-02T10:00:00Z", chat_messages: [
    { sender: "human", text: "", content: [{ type: "text", text: "쿠폰은 한 주문에 하나만 쓰게 하자" }], created_at: "2026-12-01T10:00:00Z" },
    { sender: "assistant", text: `좋습니다. 키는 ${KEY} 말고 환경 변수로.\n\`\`\`js cart/discount.js\nexport const one = true;\n\`\`\``, created_at: "2026-12-01T10:01:00Z" },
    { sender: "human", text: "그럼 discount.js 만들어 줘", created_at: "2026-12-02T10:00:00Z" },
  ] },
  { uuid: "c-2", name: "빈 대화", chat_messages: [] },
];
const gptExport = [{ conversation_id: "g-1", title: "배포 정리", create_time: 1765000000, update_time: 1765003600, current_node: "d", mapping: {
  r: { message: null, parent: null },
  s: { message: { author: { role: "system" }, content: { parts: ["숨은 지시"] } }, parent: "r" },
  a: { message: { author: { role: "user" }, content: { parts: ["Vercel로 배포할까?"] }, create_time: 1765000000 }, parent: "s" },
  x: { message: { author: { role: "assistant" }, content: { parts: ["버린 답"] } }, parent: "a" },
  b: { message: { author: { role: "assistant" }, content: { parts: ["네, 미리보기 배포부터"] } }, parent: "a" },
  c: { message: { author: { role: "tool" }, content: { parts: ["검색 결과"] } }, parent: "b" },
  d: { message: { author: { role: "user" }, content: { parts: ["좋아 그렇게 하자"] } }, parent: "c" },
} }];

/** A zip with one deflated entry, as the services send their export. */
function zip(name: string, text: string): Buffer {
  const data = zlib.deflateRawSync(Buffer.from(text));
  const n = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18); local.writeUInt16LE(n.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(data.length, 20); central.writeUInt16LE(n.length, 28); central.writeUInt32LE(0, 42);
  const start = 30 + n.length + data.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + n.length, 12); end.writeUInt32LE(start, 16);
  return Buffer.concat([local, n, data, central, n, end]);
}

describe("reading web AI exports and pasted chats", () => {
  it("reads claude.ai's export, masks secrets and skips empty conversations", () => {
    const [c, ...rest] = parseExport(Buffer.from(JSON.stringify(claudeExport)));
    expect(rest).toHaveLength(0);
    expect(c).toMatchObject({ source: "claude.ai", origId: "c-1", title: "장바구니 할인 설계" });
    expect(c.turns.map((t) => t.role)).toEqual(["user", "assistant", "user"]);
    expect(c.turns[1].text).not.toContain(KEY);
  });
  it("follows the branch ChatGPT shows, inside a zip, without system or tool turns", () => {
    const [g] = parseExport(zip("export/conversations.json", JSON.stringify(gptExport)));
    expect(g.turns.map((t) => `${t.role}:${t.text}`)).toEqual(["user:Vercel로 배포할까?", "assistant:네, 미리보기 배포부터", "user:좋아 그렇게 하자"]);
    expect(g.updatedAt).toBe(1765003600_000);
    expect(() => parseExport(Buffer.from("[{\"x\":1}]"))).toThrow(/붙여 넣으세요/);
  });
  it("reads a list wrapped in an object and keeps a voice turn's transcript", () => {
    const voice = [{ conversation_id: "g-2", title: "음성", current_node: "b", mapping: {
      a: { message: { author: { role: "user" }, content: { parts: [{ content_type: "audio_transcription", text: "이거 들려?" }, { content_type: "image_asset_pointer" }] } }, parent: null },
      b: { message: { author: { role: "assistant" }, content: { parts: ["들려요"] } }, parent: "a" },
    } }];
    const [g] = parseExport(Buffer.from(JSON.stringify({ conversations: voice })));
    expect(g.turns.map((t) => t.text)).toEqual(["이거 들려?", "들려요"]);
  });
  it("splits a pasted chat by its speakers", () => {
    const p = parsePaste("나: 로그인 어떻게 할까\n세션으로?\nGemini: 쿠키 세션을 권합니다\n**You:** 좋아", "");
    expect(p.turns.map((t) => t.role)).toEqual(["user", "assistant", "user"]);
    expect(p.turns[0].text).toBe("로그인 어떻게 할까\n세션으로?");
    expect(p.title).toBe("로그인 어떻게 할까 세션으로?");
  });
});

const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "devhub-webchats-")));
const proj = path.join(scratch, "shop");
const config: RunnerConfig = {
  host: "127.0.0.1", port: 0, tunnelPort: 0, tunnelIdleMs: 3_600_000, tunnelMaxMs: 0, token: "test-token", cwdRoot: scratch, maxSessions: 2, historyBytes: 65536,
  compileTimeoutMs: 20_000, runTimeoutMaxMs: 30_000, outputCapBytes: 65536, allowedOrigins: [], webProxy: null, dashboardPath: "/control", hooks: false, dataDir: path.join(scratch, ".data"),
  notify: { webhook: null, telegramToken: null, telegramChatId: null, kakaoRestKey: null, kakaoClientSecret: null, kakaoTokenFile: path.join(scratch, "kakao.json"), digestMin: 0, events: [], linkUrl: null },
  supervisor: { enabled: false, defaultPolicy: "assist", intervalMs: 100_000, brain: "heuristic", brainModel: null, apiKey: null, cliTimeoutMs: 1000, notifyWebhook: null },
};

describe("web conversations on a running runner", () => {
  let runner: ReturnType<typeof createRunnerServer>;
  let base = "";
  const auth = { authorization: "Bearer test-token", "content-type": "application/json" };
  const mcp = { ...auth, "x-devhub-via": "mcp" };
  const call = async (method: string, route: string, body?: unknown, headers = auth) => {
    const r = await fetch(`${base}/runner${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  let cart: WebChat;

  beforeAll(async () => {
    fs.mkdirSync(proj, { recursive: true });
    const git = (...a: string[]) => execFileSync("git", a, { cwd: proj });
    git("init", "-q");
    fs.writeFileSync(path.join(proj, "README.md"), "# shop\n");
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "init");
    fs.writeFileSync(path.join(scratch, "claude.zip"), zip("conversations.json", JSON.stringify(claudeExport)));
    runner = createRunnerServer(config);
    base = `http://127.0.0.1:${await runner.listen()}`;
  });
  afterAll(async () => {
    await runner.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  });

  it("imports an export by path or upload, and the same export twice adds nothing", async () => {
    const a = await call("POST", "/webchats/import", { path: path.join(scratch, "claude.zip") });
    expect(a.body).toMatchObject({ added: 1, updated: 0, read: 1 });
    const b = await call("POST", "/webchats/import", { data: Buffer.from(JSON.stringify(gptExport)).toString("base64") });
    expect(b.body).toMatchObject({ added: 1 });
    expect((await call("POST", "/webchats/import", { path: path.join(scratch, "claude.zip") })).body).toMatchObject({ added: 0, updated: 0 });
    const list = (await call("GET", "/webchats?q=할인")).body.chats as WebChat[];
    expect(list.map((c) => c.title)).toEqual(["장바구니 할인 설계"]);
    cart = list[0];
    expect(cart).toMatchObject({ source: "claude.ai", turns: 3, lastPrompt: "그럼 discount.js 만들어 줘" });
  });

  it("an AI sees only what a person linked to a project, and cannot import", async () => {
    expect((await call("GET", "/webchats", undefined, mcp)).body.chats).toHaveLength(0);
    expect((await call("GET", `/webchats/${cart.id}`, undefined, mcp)).status).toBe(404);
    expect((await call("POST", "/webchats/import", { text: "나: 안녕" }, mcp)).status).toBe(400);
    await call("POST", `/webchats/${cart.id}/link`, { root: proj });
    const seen = await call("GET", `/webchats/${cart.id}`, undefined, mcp);
    expect(seen.body.text).toContain("쿠폰은 한 주문에 하나만");
    expect((await call("GET", `/webchats?root=${encodeURIComponent(proj)}`)).body.chats[0].id).toBe(cart.id);
  });

  it("starts work from it: the brief goes into the project and the AI is pointed at it", async () => {
    const dry = await call("POST", `/webchats/${cart.id}/work`, { folder: proj, target: "codex", note: "테스트도", dryRun: true });
    expect(dry.body.brief).toContain("# 웹 대화에서 이어서: 장바구니 할인 설계");
    expect(dry.body.brief).toContain("- cart/discount.js");
    expect(dry.body.brief).toContain("사람이 덧붙인 말: 테스트도");
    expect(fs.readFileSync(path.join(proj, ".devhub", "takeover", ".gitignore"), "utf8")).toContain("*");
    const win = process.platform === "win32";
    const r = await call("POST", "/sessions", { preset: "custom", command: win ? "cmd /c echo hi" : "echo hi", cwd: proj, name: "웹 대화 시험", webchat: cart.id, handoff: false });
    expect(r.status).toBe(201);
    expect(r.body.session.tags).toContain(`webchat:${cart.id}`);
    const packet = await call("POST", "/webai/packet", { cwd: proj, task: "이어서", webchat: cart.id });
    expect(packet.body.packet).toContain("쿠폰은 한 주문에 하나만");
  });

  it("goes into the library as knowledge, once per project, updated when the chat went on", async () => {
    const r = await call("POST", `/webchats/${cart.id}/learn`, { root: proj, visibility: "team" });
    expect(r.body.status).toBe("created");
    expect(r.body.chat.knowledge[0]).toMatchObject({ visibility: "team" });
    expect((await call("POST", `/webchats/${cart.id}/learn`, { root: proj, visibility: "team" })).body.status).toBe("unchanged");
    const hits = (await call("GET", `/library/search?cwd=${encodeURIComponent(proj)}&q=${encodeURIComponent("쿠폰")}`)).body.hits;
    expect(hits ?? (await call("GET", `/library/search?cwd=${encodeURIComponent(proj)}&q=x`)).body).toHaveLength(1);
  });

  it("a web AI saves the conversation it is in through the connector", async () => {
    const r = await call("POST", "/webchats/save", { title: "결제 흐름", summary: "토스페이먼츠로 정함. 이유: 수수료", cwd: proj, who: "claude.ai (원격)" }, mcp);
    expect(r.body.chat).toMatchObject({ source: "커넥터", by: "claude.ai", summary: "토스페이먼츠로 정함. 이유: 수수료" });
    expect((await call("GET", "/webchats", undefined, mcp)).body.chats.map((c: WebChat) => c.title)).toContain("결제 흐름");
    expect(chatBrief(r.body.chat, [], { target: "Codex", folder: proj, devhub: "", git: "" })).toContain("## 웹 AI가 남긴 요약");
    await call("POST", `/webchats/${cart.id}/delete`, {});
    expect((await call("GET", `/webchats/${cart.id}`)).status).toBe(404);
  });
});
