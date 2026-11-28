import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { addUsage, findTranscript, priceOf, sessionUsage, usageFromTranscript } from "../src/usage.js";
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
      line("m2", "claude-haiku-5-5", { input_tokens: 1_000_000, output_tokens: 0 }),
      line("m3", "<synthetic>", { input_tokens: 99, output_tokens: 99 }),
      "{broken",
    ].join("\n");
    const u = usageFromTranscript(text)!;
    expect(u).toMatchObject({ inputTokens: 1_001_000, outputTokens: 500, cacheReadTokens: 10000, cacheWriteTokens: 2000, models: ["claude-haiku-5-5", "claude-opus-5-5"], priced: true });
    // opus 5.5: 1000*4 + 500*20 + 10000*0.2 + 1000*4*1.25 + 1000*4*2 = 29000 per million; haiku: 0.1
    expect(u.costUsd).toBeCloseTo(0.029 + 0.1, 4);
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
