import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { addUsage, codexSessionUsage, findCodexRollout, findTranscript, priceOf, sessionUsage, usageFromCodexRollout, usageFromTranscript } from "../src/usage.js";
import { withClaudeSessionId } from "../src/sessions.js";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-usage-"));
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

const line = (id: string, model: string, usage: Record<string, unknown>, type = "assistant") => JSON.stringify({ type, message: { id, model, usage } });

describe("session usage from a Claude transcript", () => {
  it("counts each message once and prices cache reads and both cache write lifetimes", () => {
    const text = [
      JSON.stringify({ type: "user", message: { content: "hi" } }),
      line("m1", "claude-opus-5-5", { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 10000, cache_creation_input_tokens: 2000, cache_creation: { ephemeral_1h_input_tokens: 1000, ephemeral_5m_input_tokens: 1000 } }),
      // The same message again (one line per content block).
      line("m1", "claude-opus-5-5", { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 10000, cache_creation_input_tokens: 2000, cache_creation: { ephemeral_1h_input_tokens: 1000, ephemeral_5m_input_tokens: 1000 } }),
      line("m2", "claude-haiku-5-5", { input_tokens: 50_000, output_tokens: 0 }),
      // a prompt over 100k tokens is priced at Haiku 5.5's long rate ($0.50 / $2.50)
      line("m4", "claude-haiku-5-5", { input_tokens: 200_000, output_tokens: 1000 }),
      line("m3", "<synthetic>", { input_tokens: 99, output_tokens: 99 }),
      "{broken",
    ].join("\n");
    const u = usageFromTranscript(text)!;
    expect(u).toMatchObject({ inputTokens: 251_000, outputTokens: 1500, cacheReadTokens: 10000, cacheWriteTokens: 2000, models: ["claude-haiku-5-5", "claude-opus-5-5"], priced: true });
    // opus 5.5: 1000*4 + 500*20 + 10000*0.2 + 1000*4*1.25 + 1000*4*2 = 29000 per million;
    // haiku: 50k*0.1 = 0.005, and the long one 200k*0.5 + 1000*2.5 = 0.1025
    expect(u.costUsd).toBeCloseTo(0.029 + 0.005 + 0.1025, 4);
  });

  it("prices fast mode at twice the standard rate", () => {
    const std = usageFromTranscript(line("a", "claude-opus-5-5", { input_tokens: 1_000_000, output_tokens: 100_000, speed: "standard" } as never))!;
    const fast = usageFromTranscript(line("b", "claude-opus-5-5", { input_tokens: 1_000_000, output_tokens: 100_000, speed: "fast" } as never))!;
    expect(std.costUsd).toBeCloseTo(4 + 2, 4);
    expect(fast.costUsd).toBeCloseTo(8 + 4, 4);
  });

  it("counts tokens of an unknown model but says its cost is missing", () => {
    const u = usageFromTranscript(line("x", "claude-future-9", { input_tokens: 10, output_tokens: 5 }))!;
    expect(u).toMatchObject({ inputTokens: 10, outputTokens: 5, costUsd: 0, priced: false });
    expect(usageFromTranscript("")).toBeNull();
    expect(priceOf("claude-sonnet-4-6")).toMatchObject({ input: 3, output: 15 });
    expect(priceOf("claude-sonnet-4-6")?.cacheRead).toBeCloseTo(0.3);
  });

  it("finds the transcript by session id in any project folder", () => {
    const id = "123e4567-e89b-12d3-a456-426614174000";
    fs.mkdirSync(path.join(home, "projects", "D--x"), { recursive: true });
    fs.writeFileSync(path.join(home, "projects", "D--x", `${id}.jsonl`), line("a", "claude-sonnet-5-5", { input_tokens: 100, output_tokens: 100 }));
    expect(findTranscript(id, home)).toBe(path.join(home, "projects", "D--x", `${id}.jsonl`));
    expect(findTranscript("../../etc", home)).toBeNull();
    expect(sessionUsage(id, home)?.outputTokens).toBe(100);
    expect(sessionUsage(null, home)).toBeNull();
    expect(sessionUsage("00000000-0000-0000-0000-000000000000", home)).toBeNull();
  });

  it("adds up", () => {
    const a = usageFromTranscript(line("a", "claude-sonnet-5-5", { input_tokens: 100, output_tokens: 100 }));
    const b = usageFromTranscript(line("b", "claude-future-9", { input_tokens: 1, output_tokens: 1 }));
    expect(addUsage(addUsage(null, a), b)).toMatchObject({ inputTokens: 101, priced: false, models: ["claude-future-9", "claude-sonnet-5-5"] });
    expect(addUsage(a, null)).toBe(a);
  });
});

describe("own Claude session id", () => {
  it("is added to plain Claude commands only", () => {
    const r = withClaudeSessionId("claude -p --output-format text", "claude")!;
    expect(r.command).toMatch(/^claude -p --output-format text --session-id [0-9a-f-]{36}$/);
    expect(r.command.endsWith(r.id)).toBe(true);
    expect(withClaudeSessionId("claude --resume abc", "claude")).toBeNull();
    expect(withClaudeSessionId("claude -c", "claude")).toBeNull();
    expect(withClaudeSessionId("claude --session-id x", "claude")).toBeNull();
    expect(withClaudeSessionId("claude | tee log", "claude")).toBeNull();
    expect(withClaudeSessionId("codex", "codex")).toBeNull();
  });
});

describe("Codex session usage from its rollout", () => {
  const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-codex-"));
  afterAll(() => fs.rmSync(codexHome, { recursive: true, force: true }));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-codex-work-"));
  afterAll(() => fs.rmSync(work, { recursive: true, force: true }));
  const tc = (input: number, cached: number, output: number) =>
    JSON.stringify({ type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: 0, output_tokens: output } } } });
  const rollout = (cwd: string, at: number, model: string, lines: string[]) =>
    [JSON.stringify({ type: "session_meta", payload: { cwd, timestamp: new Date(at).toISOString(), base_instructions: { text: "x".repeat(5000) } } }), JSON.stringify({ type: "turn_context", payload: { model, cwd } }), ...lines].join("\n");
  const write = (at: number, name: string, body: string) => {
    const d = new Date(at);
    const dir = path.join(codexHome, "sessions", String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `rollout-${name}.jsonl`), body);
  };

  it("takes the last running total and splits cached input out", () => {
    const u = usageFromCodexRollout(rollout(work, Date.now(), "gpt-test", [tc(100, 50, 10), "{bad", tc(1000, 800, 40)]))!;
    expect(u).toMatchObject({ inputTokens: 200, cacheReadTokens: 800, outputTokens: 40, costUsd: 0, models: ["gpt-test"], priced: false });
    expect(usageFromCodexRollout(rollout(work, Date.now(), "gpt-test", []))).toBeNull();
  });

  it("prices a model only when DEVHUB_PRICES names it", () => {
    const before = process.env.DEVHUB_PRICES;
    process.env.DEVHUB_PRICES = JSON.stringify([{ match: "^gpt-test$", input: 2, output: 8, cacheRead: 0.5 }, { match: "(", input: 1, output: 1 }]);
    try {
      const u = usageFromCodexRollout(rollout(work, Date.now(), "gpt-test", [tc(1_000_000, 800_000, 100_000)]))!;
      // 200k*2 + 800k*0.5 + 100k*8 = 1.6M per million
      expect(u).toMatchObject({ priced: true });
      expect(u.costUsd).toBeCloseTo(1.6, 4);
    } finally {
      if (before === undefined) delete process.env.DEVHUB_PRICES;
      else process.env.DEVHUB_PRICES = before;
    }
  });

  it("finds the rollout that started in the session's folder during the session", () => {
    const start = new Date(2026, 10, 29, 23, 59, 50).getTime();
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-codex-other-"));
    write(start + 2_000, "other-folder", rollout(other, start + 2_000, "gpt-test", [tc(9, 0, 9)]));
    write(start - 3_600_000, "too-early", rollout(work, start - 3_600_000, "gpt-test", [tc(8, 0, 8)]));
    // Crosses midnight: the day folder is the next day's.
    write(start + 20_000, "mine", rollout(process.platform === "win32" ? work.toUpperCase() : work, start + 20_000, "gpt-test", [tc(300, 100, 30)]));
    const u = codexSessionUsage(work, start, start + 60_000, codexHome)!;
    expect(u).toMatchObject({ inputTokens: 200, cacheReadTokens: 100, outputTokens: 30 });
    expect(findCodexRollout(work, start + 120_000, start + 180_000, codexHome)).toBeNull();
    fs.rmSync(other, { recursive: true, force: true });
  });
});
