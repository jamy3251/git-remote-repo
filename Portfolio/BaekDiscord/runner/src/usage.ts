import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SessionUsage } from "./protocol.js";

/**
 * Tokens and estimated cost of a Claude Code session, from its transcript
 * (`~/.claude/projects/<folder>/<session id>.jsonl`). Claude Code writes one line per content block,
 * so the same message id appears several times with the same usage: count each message once.
 *
 * The cost is an estimate at Anthropic's first-party API list prices. On a subscription plan the
 * session is not billed per token; the number then says how much the same work would cost on the API.
 */

/** $ per million tokens: input, output, cache read. Cache writes are 1.25x input (5 min) or 2x (1 h). */
const PRICES: Array<{ match: RegExp; input: number; output: number; cacheRead?: number }> = [
  { match: /fable-5-2|mythos-5-2/, input: 8, output: 40, cacheRead: 0.2 },
  { match: /fable-5|mythos-5/, input: 10, output: 50 },
  { match: /opus-5-5/, input: 4, output: 20, cacheRead: 0.2 },
  { match: /opus-(5|4-[5-9])/, input: 5, output: 25 },
  { match: /opus-4/, input: 15, output: 75 },
  { match: /sonnet-5-5/, input: 2, output: 10, cacheRead: 0.1 },
  { match: /sonnet-5/, input: 2, output: 10 },
  { match: /sonnet/, input: 3, output: 15 },
  { match: /haiku-5-5/, input: 0.1, output: 0.5 },
  { match: /haiku-4/, input: 1, output: 5 },
];

export const PRICES_AS_OF = "2026-11-03";

export function priceOf(model: string): { input: number; output: number; cacheRead: number } | null {
  const p = PRICES.find((x) => x.match.test(model));
  return p ? { input: p.input, output: p.output, cacheRead: p.cacheRead ?? p.input * 0.1 } : null;
}

interface RawUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number };
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

/** Sum a transcript's text. Lines that are not assistant messages with usage are skipped. */
export function usageFromTranscript(text: string): SessionUsage | null {
  const seen = new Map<string, { model: string; u: RawUsage }>();
  let anon = 0;
  for (const line of text.split("\n")) {
    if (!line.includes('"usage"')) continue;
    let rec: { type?: string; message?: { id?: string; model?: string; usage?: RawUsage } };
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    const m = rec.message;
    if (rec.type !== "assistant" || !m?.usage || !m.model || m.model === "<synthetic>") continue;
    seen.set(m.id ?? `anon-${anon++}`, { model: m.model, u: m.usage });
  }
  if (!seen.size) return null;
  const out: SessionUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, models: [], priced: true };
  const models = new Set<string>();
  for (const { model, u } of seen.values()) {
    models.add(model);
    const input = num(u.input_tokens);
    const output = num(u.output_tokens);
    const read = num(u.cache_read_input_tokens);
    const write = num(u.cache_creation_input_tokens);
    const write1h = Math.min(write, num(u.cache_creation?.ephemeral_1h_input_tokens));
    out.inputTokens += input;
    out.outputTokens += output;
    out.cacheReadTokens += read;
    out.cacheWriteTokens += write;
    const p = priceOf(model);
    if (!p) {
      out.priced = false;
      continue;
    }
    out.costUsd += (input * p.input + output * p.output + read * p.cacheRead + (write - write1h) * p.input * 1.25 + write1h * p.input * 2) / 1_000_000;
  }
  out.models = [...models].sort();
  out.costUsd = Math.round(out.costUsd * 10000) / 10000;
  return out;
}

/** Where Claude Code keeps a session's transcript: any project folder holding `<id>.jsonl`. */
export function findTranscript(claudeSessionId: string, home = process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), ".claude")): string | null {
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(claudeSessionId)) return null;
  const root = path.join(home, "projects");
  let dirs: string[];
  try {
    dirs = fs.readdirSync(root);
  } catch {
    return null;
  }
  for (const d of dirs) {
    const f = path.join(root, d, `${claudeSessionId}.jsonl`);
    if (fs.existsSync(f)) return f;
  }
  return null;
}

/** Usage of a finished Claude session, or null when its transcript is not there (or has no usage yet). */
export function sessionUsage(claudeSessionId: string | null, home?: string): SessionUsage | null {
  if (!claudeSessionId) return null;
  const f = findTranscript(claudeSessionId, home);
  if (!f) return null;
  try {
    // A long session's transcript can be large; usage lines are what we need, so read it whole once.
    if (fs.statSync(f).size > 200 * 1024 * 1024) return null;
    return usageFromTranscript(fs.readFileSync(f, "utf8"));
  } catch {
    return null;
  }
}

/** Add up entries (for "today" / "7 days" / by person). */
export function addUsage(a: SessionUsage | null, b: SessionUsage | null | undefined): SessionUsage | null {
  if (!b) return a;
  if (!a) return { ...b, models: [...b.models] };
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
    costUsd: Math.round((a.costUsd + b.costUsd) * 10000) / 10000,
    models: [...new Set([...a.models, ...b.models])].sort(),
    priced: a.priced && b.priced,
  };
}
