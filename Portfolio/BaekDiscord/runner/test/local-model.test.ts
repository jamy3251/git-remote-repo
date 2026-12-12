import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LocalBrain, createBrain } from "../src/supervisor/brain.js";
import { LOCAL_MODEL_RE, localAgentEnv } from "../src/sessions.js";
import { buildRoster } from "../src/crew.js";
import { CrewManager } from "../src/crewmanager.js";
import { findPreset } from "../src/presets.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-local-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

/** A fake Ollama: /v1/models lists models, /v1/chat/completions answers with `reply`. */
function ollama(reply: string, models = ["nomic-embed-text", "qwen3.5:9b"]) {
  const calls: Array<{ url: string; body: unknown }> = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (u.endsWith("/models")) return new Response(JSON.stringify({ data: models.map((id) => ({ id })) }), { status: 200 });
    if (u.endsWith("/chat/completions")) return new Response(JSON.stringify({ choices: [{ message: { content: reply } }], usage: { prompt_tokens: 120, completion_tokens: 30 } }), { status: 200 });
    return new Response("no", { status: 404 });
  }) as typeof fetch;
  return { f, calls };
}

describe("local brain", () => {
  it("finds the server and a chat model on first use, drops <think>, counts tokens, and judges", async () => {
    const usage: number[][] = [];
    const { f, calls } = ollama('<think>생각 중</think>{"state":"waiting_input","summary":"확인 질문","action":"respond","input":"1\\r","confidence":0.9,"rationale":"안전"}');
    const b = new LocalBrain(["http://127.0.0.1:11434"], null, 5000, (i, o) => usage.push([i, o]), f);
    expect(b.kind).toBe("local");
    const d = await b.judge({ sessionName: "s", preset: "claude", cwd: "/x", goal: null, tail: ["Proceed? 1) yes"], heuristic: { state: "waiting_input", reason: "질문", danger: false, dangerReason: null } } as never);
    expect(d).toMatchObject({ action: "respond", input: "1\r" });
    expect(b.model).toBe("qwen3.5:9b");
    expect(calls[0].url).toBe("http://127.0.0.1:11434/v1/models");
    expect((calls[1].body as { model: string }).model).toBe("qwen3.5:9b");
    expect(usage).toEqual([[120, 30]]);
    // Resolved once: the next call goes straight to chat.
    expect(await b.complete("sys", [{ role: "user", content: "hi" }])).toContain('"action":"respond"');
    expect(calls.filter((c) => c.url.endsWith("/models"))).toHaveLength(1);
  });

  it("answers null (not an error) when no local server runs; createBrain picks it only when asked", async () => {
    const down = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    const b = new LocalBrain(["http://127.0.0.1:11434"], "qwen3.5:9b", 1000, undefined, down);
    expect(await b.complete("s", [{ role: "user", content: "x" }])).toBeNull();
    expect(await b.judge({ sessionName: "s", preset: "p", cwd: "/", goal: null, tail: [], heuristic: { state: "idle", reason: "", danger: false, dangerReason: null } } as never)).toBeNull();
    expect(createBrain({ preference: "local", model: null, apiKey: null, cliTimeoutMs: 1000 }).kind).toBe("local");
    expect(createBrain({ preference: "heuristic", model: null, apiKey: null, cliTimeoutMs: 1000 }).kind).toBe("heuristic");
  });
});

describe("Claude Code on the local model", () => {
  it("maps every model tier to the local model, sends no Anthropic key, and takes Ollama model names", () => {
    const env = localAgentEnv("http://127.0.0.1:11434/v1", "qwen3.5:9b");
    expect(env.ANTHROPIC_BASE_URL).toBe("http://127.0.0.1:11434");
    expect(env.ANTHROPIC_API_KEY).toBe("");
    expect(env.ANTHROPIC_AUTH_TOKEN).toBe("ollama");
    for (const k of ["ANTHROPIC_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL", "CLAUDE_CODE_SUBAGENT_MODEL"]) expect(env[k]).toBe("qwen3.5:9b");
    expect(LOCAL_MODEL_RE.test("hf.co/unsloth/Qwen3-Coder:Q4_K_M")).toBe(true);
    expect(LOCAL_MODEL_RE.test("qwen; rm -rf /")).toBe(false);
    expect(findPreset("claude-local")?.local).toBe(true);
    expect(findPreset("claude-local-read")?.command).toContain("--disallowedTools");
  });

  it("the roster has a free local coder only when both Ollama and Claude Code are here", () => {
    const on = buildRoster({ claude: true, codex: false, local: { endpoint: "http://127.0.0.1:11434/v1", model: "qwen3.5:9b" } }).find((m) => m.id === "local-coder")!;
    expect(on).toMatchObject({ available: true, vendor: "local", tier: "free", writes: true, preset: "claude-local", model: "qwen3.5:9b" });
    expect(buildRoster({ claude: true, codex: true, local: null }).find((m) => m.id === "local-coder")!.available).toBe(false);
  });
});

describe("a board kept on this PC", () => {
  it("plans with the local brain and gives every task to a local member, never Claude or Codex", async () => {
    const root = fs.mkdtempSync(path.join(scratch, "p-"));
    let apiCalls = 0;
    let localCalls = 0;
    const plan = JSON.stringify({
      tasks: [
        { title: "구현", role: "code", detail: "x", done: "y", deps: [], risk: "high" },
        { title: "테스트", role: "test", detail: "t", done: "통과", deps: [0], risk: "low" },
        { title: "요약", role: "summarize", detail: "s", done: "", deps: [1], risk: "low" },
      ],
    });
    const started: string[] = [];
    const m = new CrewManager({
      brain: { kind: "api", model: "x", judge: async () => null, complete: async () => (apiCalls++, plan) },
      localBrain: { kind: "local", model: "qwen3.5:9b", judge: async () => null, complete: async () => (localCalls++, plan) },
      file: null,
      roster: () => buildRoster({ claude: true, codex: true, local: { endpoint: "http://127.0.0.1:11434/v1", model: "qwen3.5:9b" } }),
      context: () => ({ brief: "", memory: "", files: "" }),
      startCli: (_r, _t, member) => {
        started.push(member.id);
        return { sessionId: `s${started.length}` };
      },
      runLocal: async () => "RESULT: ok",
      notify: () => {},
      changed: () => {},
      log: () => {},
    });
    await m.plan(root, "기능 추가", { localOnly: true });
    expect(localCalls).toBe(1);
    expect(apiCalls).toBe(0);
    const b = m.view(root)!;
    expect(b.localOnly).toBe(true);
    // The risky code got its automatic review too: all of it on local members.
    expect(b.tasks.length).toBeGreaterThanOrEqual(4);
    expect(b.tasks.map((t) => t.assignee)).toEqual(expect.arrayContaining(["local-coder"]));
    for (const t of b.tasks) expect(["local-coder", "local"]).toContain(t.assignee);
    expect(b.tasks.find((t) => t.role === "summarize")?.assignee).toBe("local");
    expect(m.candidates(root, b.tasks[0].id).every((c) => c.member === "local-coder" || c.member === "local")).toBe(true);
    expect(() => m.reassign(root, b.tasks[0].id, "claude-strong")).toThrow(/맡을 수 없습니다/);
    m.start(root, b.tasks[0].id);
    expect(started).toEqual(["local-coder"]);
  });

  it("refuses a local-only plan when no local model can change files", async () => {
    const root = fs.mkdtempSync(path.join(scratch, "q-"));
    const m = new CrewManager({
      brain: { kind: "api", model: "x", judge: async () => null, complete: async () => "{}" },
      localBrain: { kind: "local", model: null, judge: async () => null, complete: async () => "{}" },
      file: null,
      roster: () => buildRoster({ claude: true, codex: true, local: null }),
      context: () => ({ brief: "", memory: "", files: "" }),
      startCli: () => ({ sessionId: "x" }),
      runLocal: async () => "",
      notify: () => {},
      changed: () => {},
      log: () => {},
    });
    await expect(m.plan(root, "x", { localOnly: true })).rejects.toThrow(/로컬 참여자/);
  });
});

describe("instructions for a small local model", () => {
  it("put its own task first and the shared goal last, marked as not its job", async () => {
    const { taskPrompt, newTask } = await import("../src/board.js");
    const t = newTask({ id: "a", title: "math.js에 subtract 추가", role: "code", detail: "subtract(a,b)", done: "", deps: [], risk: "low" });
    const other = newTask({ id: "b", title: "README 한 줄", role: "docs", detail: "", done: "", deps: ["a"], risk: "low" });
    const narrow = taskPrompt("subtract 추가하고 README에도 적기", t, [t, other], [], false, [], true);
    expect(narrow.startsWith("## 당신이 할 일 (코드) — 이것만 합니다")).toBe(true);
    expect(narrow.indexOf("subtract 추가하고 README")).toBeGreaterThan(narrow.indexOf("하지 마세요"));
    expect(taskPrompt("목표", t, [t], [], false).startsWith("## 작업반 공동 목표")).toBe(true);
  });
});
