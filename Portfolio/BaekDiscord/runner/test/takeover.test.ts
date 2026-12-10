import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { claudeProjectSlug, findConversation, listConversations, memoryFiles, planTakeover, readConversation } from "../src/takeover.js";
import { firstMessageArg } from "../src/sessions.js";

const firstLine = (s: string) => s.split("\n")[0];
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-takeover-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const claude = path.join(scratch, "claude-home");
const codex = path.join(scratch, "codex-home");
const proj = path.join(scratch, "work", "shop");
fs.mkdirSync(proj, { recursive: true });
fs.writeFileSync(path.join(proj, "AGENTS.md"), "테스트는 npm test로 돌린다\n");
fs.writeFileSync(path.join(scratch, "work", "CLAUDE.md"), "한국어로 답한다\n");

const CID = "11111111-2222-3333-4444-555555555555";
const XID = "01a2aaaa-bbbb-7ccc-8ddd-eeeeeeeeeeee";
const homes = { claude, codex };

const jl = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
// a Claude Code transcript
const cdir = path.join(claude, "projects", claudeProjectSlug(proj));
fs.mkdirSync(cdir, { recursive: true });
fs.writeFileSync(
  path.join(cdir, `${CID}.jsonl`),
  jl([
    { type: "permission-mode", permissionMode: "default" },
    { type: "user", sessionId: CID, cwd: proj, timestamp: "2026-12-10T01:00:00Z", message: { role: "user", content: "장바구니에 쿠폰 적용 넣어줘" } },
    { type: "assistant", sessionId: CID, cwd: proj, message: { role: "assistant", content: [{ type: "text", text: "쿠폰 모듈부터 만들겠습니다." }, { type: "tool_use", name: "Write", input: { file_path: path.join(proj, "coupon.ts"), content: "x" } }] } },
    { type: "user", sessionId: CID, cwd: proj, message: { role: "user", content: [{ type: "tool_result", content: "ok" }] } },
    { type: "assistant", sessionId: CID, cwd: proj, message: { role: "assistant", content: [{ type: "tool_use", name: "Bash", input: { command: "npm test" } }] } },
    { type: "user", sessionId: CID, cwd: proj, message: { role: "user", content: "<system-reminder>무시</system-reminder>" } },
    { type: "user", sessionId: CID, cwd: proj, message: { role: "user", content: "만료된 쿠폰도 막아줘 sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789" } },
    { type: "assistant", sessionId: CID, cwd: proj, message: { role: "assistant", content: [{ type: "text", text: "만료 검사 추가 중입니다." }] } },
    { type: "ai-title", aiTitle: "쿠폰 적용" },
  ]),
);
// Claude's own memory for that folder
fs.mkdirSync(path.join(cdir, "memory"), { recursive: true });
fs.writeFileSync(path.join(cdir, "memory", "MEMORY.md"), "- [쿠폰 규칙](coupon.md) — 중복 적용 금지\n");
fs.writeFileSync(path.join(cdir, "memory", "coupon.md"), "쿠폰은 한 주문에 하나만\n");
// a Codex rollout
const xdir = path.join(codex, "sessions", "2026", "12", "09");
fs.mkdirSync(xdir, { recursive: true });
fs.writeFileSync(
  path.join(xdir, `rollout-2026-12-09T10-00-00-${XID}.jsonl`),
  jl([
    { type: "session_meta", payload: { id: XID, cwd: proj, timestamp: "2026-12-09T10:00:00Z" } },
    { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>\n<cwd>x</cwd></environment_context>" }] } },
    { type: "event_msg", payload: { type: "user_message", message: "결제 화면 버튼 고쳐줘" } },
    { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "결제 화면 버튼 고쳐줘" }] } },
    { type: "response_item", payload: { type: "custom_tool_call", name: "apply_patch", input: "*** Begin Patch\n*** Update File: pay.tsx\n@@\n-a\n+b\n*** End Patch" } },
    { type: "response_item", payload: { type: "function_call", name: "shell", arguments: JSON.stringify({ command: ["npm", "run", "lint"] }) } },
    { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "버튼 색을 고쳤습니다." }] } },
  ]),
);

describe("takeover", () => {
  it("lists both kinds of conversation for a folder, without injected context", () => {
    const list = listConversations({ ...homes, cwd: proj });
    expect(list.map((c) => c.agent).sort()).toEqual(["claude", "codex"]);
    const c = list.find((x) => x.agent === "claude")!;
    expect(c).toMatchObject({ id: CID, title: "쿠폰 적용", firstPrompt: "장바구니에 쿠폰 적용 넣어줘" });
    expect(c.lastPrompt).toMatch(/^만료된 쿠폰도 막아줘/);
    const x = list.find((y) => y.agent === "codex")!;
    expect(x).toMatchObject({ id: XID, firstPrompt: "결제 화면 버튼 고쳐줘" });
    expect(listConversations({ ...homes, cwd: path.join(scratch, "elsewhere") })).toEqual([]);
    expect(findConversation("claude", CID, homes)?.id).toBe(CID);
    expect(findConversation("codex", XID, homes)?.id).toBe(XID);
    expect(findConversation("claude", "../../etc", homes)).toBeNull();
  });

  it("reads turns, files touched and commands run from each format", () => {
    const ct = readConversation(findConversation("claude", CID, homes)!);
    expect(ct.filter((t) => t.role === "user").map((t) => firstLine(t.text))).toEqual(["장바구니에 쿠폰 적용 넣어줘", expect.stringMatching(/^만료된/)]);
    expect(ct.find((t) => t.file)?.file).toBe(path.join(proj, "coupon.ts"));
    expect(ct.find((t) => t.cmd)?.cmd).toBe("npm test");
    const xt = readConversation(findConversation("codex", XID, homes)!);
    expect(xt.filter((t) => t.role === "user")).toHaveLength(1);
    expect(xt.find((t) => t.file)?.file).toBe("pay.tsx");
    expect(xt.find((t) => t.cmd)?.cmd).toBe("npm run lint");
    expect(xt.at(-1)).toEqual({ role: "assistant", text: "버튼 색을 고쳤습니다." });
  });

  it("gathers instruction files up the tree and Claude's project memory", () => {
    const labels = memoryFiles(proj, { ...homes, stopAt: scratch }).map((m) => m.label);
    expect(labels.some((l) => l.startsWith("AGENTS.md"))).toBe(true);
    expect(labels.some((l) => l.startsWith("CLAUDE.md"))).toBe(true);
    expect(labels.filter((l) => l.startsWith("Claude 기억"))).toEqual([expect.stringContaining("MEMORY.md"), expect.stringContaining("coupon.md")]);
  });

  it("lets the same AI resume its own conversation, and hands another AI the brief", () => {
    const conv = findConversation("claude", CID, homes)!;
    const same = planTakeover(conv, "claude", { ...homes, stopAt: scratch });
    expect(same).toMatchObject({ preset: "claude", resume: CID, initialMessage: null, cwd: proj });
    const brief = fs.readFileSync(same.file, "utf8");
    expect(same.file.startsWith(path.join(proj, ".devhub", "takeover"))).toBe(true);
    expect(fs.readFileSync(path.join(proj, ".devhub", "takeover", ".gitignore"), "utf8")).toContain("*");
    for (const s of ["쿠폰 적용", "장바구니에 쿠폰 적용 넣어줘", "coupon.ts", "`npm test`", "만료 검사 추가 중입니다.", "쿠폰은 한 주문에 하나만", "테스트는 npm test로", "한국어로 답한다"]) expect(brief).toContain(s);
    expect(brief).not.toContain("sk-ant-api03-ABCDEFGHIJKLMNOP");
    expect(brief).not.toContain("무시");

    const other = planTakeover(conv, "codex", { ...homes, stopAt: scratch, note: "테스트까지" });
    expect(other).toMatchObject({ preset: "codex", resume: null, prompt: null });
    expect(other.initialMessage).toMatch(/^다른 AI\(Claude Code\)가 하던 일을 이어받습니다\. 먼저 \.devhub\/takeover\/.+\.md 파일을/);
    expect(other.initialMessage).toContain("덧붙임: 테스트까지");
    const once = planTakeover(findConversation("codex", XID, homes)!, "claude-print", { ...homes, stopAt: scratch });
    expect(once).toMatchObject({ preset: "claude-print", resume: null, initialMessage: null });
    expect(once.prompt).toContain("결제 화면 버튼 고쳐줘");
    expect(once.prompt).toContain("pay.tsx");
  });

  it("quotes a first message safely for the command line", () => {
    expect(firstMessageArg('먼저 C:\\a\\b.md 읽고 "이어서" 100% 해!\n다음')).toBe('"먼저 C:/a/b.md 읽고 이어서 100 해 다음"');
    expect(firstMessageArg("  ")).toBeNull();
    expect(firstMessageArg(3)).toBeNull();
  });
});
