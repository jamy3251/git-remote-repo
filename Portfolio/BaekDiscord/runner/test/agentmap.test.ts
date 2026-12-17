import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AgentMap, actionOf, agentsText, handleAgentTool, pathsOverlap, relPath, stepText } from "../src/agentmap.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-agentmap-"));
const root = path.join(scratch, "shop");
const other = path.join(scratch, "blog");
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const clockAt = (start = 1_800_000_000_000) => {
  let t = start;
  const c = () => t;
  c.add = (ms: number) => (t += ms);
  return c as (() => number) & { add: (ms: number) => number };
};
const agent = (m: AgentMap, id: string, name: string, r = root) => m.upsertAgent({ id, name, kind: "claude", cwd: r, root: r, source: "session", by: "정모" });

describe("agent map: paths and actions", () => {
  it("makes paths relative to the project and compares them as files and folders", () => {
    expect(relPath(root, path.join(root, "web", "a.tsx"))).toBe("web/a.tsx");
    expect(relPath(root, "web\\b.ts")).toBe("web/b.ts");
    expect(relPath(root, root)).toBe(".");
    expect(relPath(root, path.join(other, "x.md"))).toMatch(/blog\/x\.md$/);
    expect(pathsOverlap("web/a.tsx", "web/a.tsx")).toBe(true);
    expect(pathsOverlap("web", "web/a.tsx")).toBe(true);
    expect(pathsOverlap("Web/A.tsx", "web/a.tsx")).toBe(true);
    expect(pathsOverlap("web/ab", "web/a")).toBe(false);
    expect(pathsOverlap(".", "server/x.ts")).toBe(true);
  });

  it("reads Claude and Codex tool calls as actions, hides secrets in commands", () => {
    expect(actionOf(root, "Edit", { file_path: path.join(root, "web", "cart.tsx") }, 1)).toEqual({ at: 1, kind: "edit", tool: "Edit", path: "web/cart.tsx" });
    expect(actionOf(root, "Read", { file_path: "README.md" }, 1).kind).toBe("read");
    expect(actionOf(root, "Write", { file_path: "new.ts" }, 1).kind).toBe("write");
    const run = actionOf(root, "Bash", { command: "curl -H 'Authorization: Bearer ghp_abcdefghijklmnopqrstuvwxyz0123456789' https://x" }, 1);
    expect(run.kind).toBe("run");
    expect(run.command).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
    expect(actionOf(root, "exec_command", { command: ["npm", "test"] }, 1)).toMatchObject({ kind: "run", command: "npm test" });
    expect(actionOf(root, "apply_patch", { input: "*** Begin Patch\n*** Update File: server/api.ts\n@@" }, 1)).toMatchObject({ kind: "edit", path: "server/api.ts" });
    expect(actionOf(root, "Grep", { pattern: "TODO" }, 1)).toMatchObject({ kind: "search", command: "TODO" });
    expect(actionOf(root, "WebFetch", { url: "https://react.dev" }, 1)).toMatchObject({ kind: "web", command: "https://react.dev" });
    expect(actionOf(root, "Mystery", null, 1)).toEqual({ at: 1, kind: "other", tool: "Mystery" });
    expect(stepText({ at: 1, kind: "edit", tool: "Edit", path: "web/cart.tsx" })).toBe("web/cart.tsx 고치는 중");
    expect(stepText({ at: 1, kind: "run", tool: "Bash", command: "npm test" })).toBe("npm test 실행 중");
  });
});

describe("agent map: who does what", () => {
  it("keeps the last 30 actions and says what the agent is doing now", () => {
    const m = new AgentMap(null, clockAt());
    agent(m, "s1", "결제반");
    expect(m.now("s1")).toBeNull();
    for (let i = 0; i < 40; i++) m.observe("s1", { tool: "Read", input: { file_path: `f${i}.ts` } });
    m.observe("s1", { tool: "Edit", input: { file_path: path.join(root, "web", "cart.tsx") } });
    expect(m.get("s1")!.actions).toHaveLength(30);
    expect(m.now("s1")).toBe("web/cart.tsx 고치는 중");
    expect(m.observe("nobody", { tool: "Read", input: {} })).toBeNull();
    expect(m.observe("s1", { tool: null, input: null })).toBeNull();
  });

  it("reports a claim on a held path without refusing it, and two agents editing one file", () => {
    const c = clockAt();
    const m = new AgentMap(null, c);
    agent(m, "a", "결제반");
    agent(m, "b", "화면반");
    agent(m, "z", "블로그", other);
    expect(m.claim("a", ["web/components"], "장바구니 쿠폰")).toEqual({ ok: true, conflicts: [] });
    const r = m.claim("b", [path.join(root, "web", "components", "cart.tsx")], "버튼 색");
    expect(r.ok).toBe(true);
    expect(r.conflicts).toEqual([{ agent: "a", name: "결제반", paths: ["web/components"], why: "장바구니 쿠폰", since: c() }]);
    // A different project never conflicts.
    expect(m.claim("z", ["web/components"], "글").conflicts).toEqual([]);
    const snap = m.snapshot(root);
    expect(snap.agents.map((a) => a.id).sort()).toEqual(["a", "b"]);
    expect(snap.conflicts[0]).toMatchObject({ kind: "claim", paths: ["web/components"] });

    // Editing a file another agent claimed is recorded; so is two agents editing one file.
    m.release("b");
    m.observe("b", { tool: "Edit", input: { file_path: "web/components/cart.tsx" } });
    m.observe("a", { tool: "Edit", input: { file_path: "web/components/cart.tsx" } });
    const kinds = m.snapshot(root).conflicts.map((x) => x.kind);
    expect(kinds).toContain("edit");
    expect(m.relations(root).some((x) => x.kind === "conflict")).toBe(true);
  });

  it("lets claims expire without activity, refreshes them with activity, and frees them when the agent ends", () => {
    const c = clockAt();
    const m = new AgentMap(null, c);
    agent(m, "a", "결제반");
    agent(m, "b", "화면반");
    m.claim("a", ["server"], "API", 30);
    c.add(20 * 60_000);
    m.observe("a", { tool: "Read", input: { file_path: "server/x.ts" } });
    c.add(20 * 60_000);
    expect(m.snapshot(root).agents.find((x) => x.id === "a")!.claims).toHaveLength(1);
    c.add(31 * 60_000);
    expect(m.snapshot(root).agents.find((x) => x.id === "a")!.claims).toEqual([]);
    m.claim("b", ["web"], "화면");
    m.end("b");
    const b = m.snapshot(root).agents.find((x) => x.id === "b")!;
    expect(b).toMatchObject({ status: "ended", claims: [] });
    c.add(31 * 60_000);
    expect(m.snapshot(root).agents.find((x) => x.id === "b")).toBeUndefined();
  });

  it("releases some paths or all, and grows one claim instead of stacking", () => {
    const m = new AgentMap(null, clockAt());
    agent(m, "a", "결제반");
    m.claim("a", ["server", "web/a.ts"], "처음");
    m.claim("a", ["docs"], "문서도");
    expect(m.snapshot(root).agents[0].claims).toEqual([expect.objectContaining({ paths: ["server", "web/a.ts", "docs"], why: "문서도" })]);
    expect(m.release("a", ["server"])).toEqual(["web/a.ts", "docs"]);
    expect(m.release("a")).toEqual([]);
  });

  it("delivers messages to one agent, by name, or to everyone in the project, once", () => {
    const m = new AgentMap(null, clockAt());
    agent(m, "a", "결제반");
    agent(m, "b", "화면반");
    agent(m, "z", "블로그", other);
    expect(m.tell("a", "화면반", "cart.tsx 버튼은 그대로 두세요")).toMatchObject({ to: "b" });
    expect(m.tell("a", "*", "API 응답 바꿨습니다")).toMatchObject({ to: "*" });
    expect(m.tell("a", "없는반", "x")).toBeNull();
    expect(m.tell("a", "b", "   ")).toBeNull();
    expect(m.unreadCount("b")).toBe(2);
    expect(m.unreadCount("z")).toBe(0);
    expect(m.unreadCount("a")).toBe(0);
    expect(m.inbox("b").map((x) => x.text)).toEqual(["cart.tsx 버튼은 그대로 두세요", "API 응답 바꿨습니다"]);
    expect(m.inbox("b")).toEqual([]);
    m.note("b", "a", "review", "쿠폰 검토 부탁");
    expect(m.relations(root).map((r) => r.kind)).toEqual(["tell", "tell", "review"]);
  });

  it("keeps claims, messages and roles across a restart, and ends the runner's own agents", () => {
    const file = path.join(scratch, "map.json");
    const c = clockAt();
    const m = new AgentMap(file, c);
    agent(m, "a", "결제반");
    m.upsertAgent({ id: "mcp:web", name: "web", kind: "web", cwd: root, root, source: "mcp" });
    m.setRole("a", "결제 API", "정모");
    m.claim("mcp:web", ["docs"], "안내 글");
    m.tell("mcp:web", "a", "안녕");
    m.flush();
    const again = new AgentMap(file, c);
    expect(again.get("a")).toMatchObject({ role: "결제 API", roleBy: "정모" });
    expect(again.get("a")!.endedAt).not.toBeNull();
    expect(again.get("mcp:web")!.endedAt).toBeNull();
    expect(again.snapshot(root).agents.find((x) => x.id === "mcp:web")!.claims[0].paths).toEqual(["docs"]);
    expect(again.inbox("a").map((x) => x.text)).toEqual(["안녕"]);
    // A broken file starts empty.
    fs.writeFileSync(path.join(scratch, "bad.json"), "{");
    expect(new AgentMap(path.join(scratch, "bad.json")).snapshot().agents).toEqual([]);
  });
});

describe("agent map: MCP tools and text", () => {
  it("answers the five tools for a runner session and registers an outside MCP caller", () => {
    const m = new AgentMap(null, clockAt());
    agent(m, "s1", "결제반");
    agent(m, "s2", "화면반");
    m.observe("s2", { tool: "Edit", input: { file_path: "web/components/cart.tsx" } });
    expect(handleAgentTool(m, { id: "s1" }, "devhub_whoami", { role: "결제 API" })).toContain("담당: 결제 API");
    m.claim("s2", ["web/components"], "버튼 색");
    const claimed = handleAgentTool(m, { id: "s1" }, "devhub_hold", { paths: ["web/components/cart.tsx"], why: "쿠폰" });
    expect(claimed).toContain("화면반가 web/components를 맡고 있음: 버튼 색");
    expect(handleAgentTool(m, { id: "s1" }, "devhub_tell", { to: "화면반", text: "cart.tsx 위쪽만 고칠게요" })).toBe("남겼습니다 → 화면반");
    expect(handleAgentTool(m, { id: "s1" }, "devhub_tell", { to: "없음", text: "x" })).toContain("그런 에이전트가 없습니다");
    const who2 = handleAgentTool(m, { id: "s2" }, "devhub_whoami", {});
    expect(who2).toContain("받은 말 1개");
    expect(who2).toContain("결제반: cart.tsx 위쪽만 고칠게요");
    expect(who2).toContain("! 겹침");
    const list = handleAgentTool(m, { id: "s1" }, "devhub_agents", { cwd: root });
    expect(list).toContain("결제반 [claude · 일하는 중] · 담당: 결제 API");
    expect(list).toContain("화면반");
    expect(list).toContain("web/components/cart.tsx 고치는 중");
    expect(handleAgentTool(m, { id: "s1" }, "devhub_unhold", { paths: ["web/components/cart.tsx"] })).toBe("맡은 곳을 모두 놓았습니다");
    // Unknown caller with no name cannot act; with a name and folder it is registered.
    expect(handleAgentTool(m, { id: null }, "devhub_hold", { paths: ["x"] })).toContain("누구인지 알 수 없습니다");
    expect(handleAgentTool(m, { id: null, name: "웹 Claude" }, "devhub_hold", { cwd: root, paths: ["docs"], why: "안내" })).toBe("맡았습니다: docs");
    expect(m.get("mcp:웹 claude")).toMatchObject({ source: "mcp", kind: "web" });
    expect(handleAgentTool(m, { id: "s1" }, "devhub_nope", {})).toContain("모르는 도구");
  });

  it("says when nobody is working", () => {
    expect(agentsText(new AgentMap(null).snapshot(root))).toBe("지금 이 프로젝트에서 일하는 에이전트가 없습니다");
  });
});
