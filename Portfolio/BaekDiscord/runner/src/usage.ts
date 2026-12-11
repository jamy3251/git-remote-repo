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
/** `long`: a dearer rate for a request whose prompt (input + cache) is over `above` tokens. */
const PRICES: Array<{ match: RegExp; input: number; output: number; cacheRead?: number; long?: { above: number; input: number; output: number } }> = [
  { match: /fable-5-2|mythos-5-2/, input: 8, output: 40, cacheRead: 0.2 },
  { match: /fable-5|mythos-5/, input: 10, output: 50 },
  { match: /opus-5-5/, input: 4, output: 20, cacheRead: 0.2 },
  { match: /opus-(5|4-[5-9])/, input: 5, output: 25 },
  { match: /opus-4/, input: 15, output: 75 },
  { match: /sonnet-5-5/, input: 2, output: 10, cacheRead: 0.1 },
  { match: /sonnet-5/, input: 2, output: 10 },
  { match: /sonnet/, input: 3, output: 15 },
  { match: /haiku-5-5/, input: 0.1, output: 0.5, long: { above: 100_000, input: 0.5, output: 2.5 } },
  { match: /haiku-4/, input: 1, output: 5 },
];

export const PRICES_AS_OF = "2026-11-03";

/**
 * Extra prices from DEVHUB_PRICES, a JSON array of {match, input, output, cacheRead?} ($ per million
 * tokens; match is a regex source). Checked before the built-in table. OpenAI models have no built-in
 * price: DevHub does not guess one, so a Codex session counts tokens and says its cost is missing
 * until the person running DevHub enters the price they pay.
 */
function extraPrices(raw = process.env.DEVHUB_PRICES): typeof PRICES {
  if (!raw) return [];
  try {
    const list: unknown = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    const out: typeof PRICES = [];
    for (const x of list as Array<Record<string, unknown>>) {
      const ok = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0;
      if (typeof x?.match !== "string" || !ok(x.input) || !ok(x.output) || (x.cacheRead !== undefined && !ok(x.cacheRead))) continue;
      try {
        out.push({ match: new RegExp(x.match), input: x.input as number, output: x.output as number, cacheRead: x.cacheRead as number | undefined });
      } catch {
        // A bad pattern is skipped, not fatal.
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function priceOf(model: string, promptTokens = 0): { input: number; output: number; cacheRead: number } | null {
  const p = [...extraPrices(), ...PRICES].find((x) => x.match.test(model));
  if (!p) return null;
  if (p.long && promptTokens > p.long.above) return { input: p.long.input, output: p.long.output, cacheRead: p.long.input * 0.1 };
  return { input: p.input, output: p.output, cacheRead: p.cacheRead ?? p.input * 0.1 };
}

interface RawUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number };
  /** "fast": fast mode, twice the standard rate on every model that offers it. */
  speed?: string;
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
    const p = priceOf(model, input + read + write);
    if (!p) {
      out.priced = false;
      continue;
    }
    const rate = u.speed === "fast" ? 2 : 1;
    out.costUsd += (rate * (input * p.input + output * p.output + read * p.cacheRead + (write - write1h) * p.input * 1.25 + write1h * p.input * 2)) / 1_000_000;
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

/**
 * Tokens of a Codex session, from its rollout file (`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`).
 * Codex writes a running total in each `token_count` event, so the last total is the session's use.
 * OpenAI's input count includes cached input: the part read from cache is split out like Claude's.
 */
export function usageFromCodexRollout(text: string): SessionUsage | null {
  let total: Record<string, unknown> | null = null;
  const models = new Set<string>();
  for (const line of text.split("\n")) {
    if (!line.includes('"token_count"') && !line.includes('"turn_context"')) continue;
    let rec: { type?: string; payload?: { type?: string; model?: unknown; info?: { total_token_usage?: Record<string, unknown> } | null } };
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (rec.type === "turn_context" && typeof rec.payload?.model === "string") models.add(rec.payload.model.slice(0, 80));
    if (rec.type === "event_msg" && rec.payload?.type === "token_count" && rec.payload.info?.total_token_usage) total = rec.payload.info.total_token_usage;
  }
  if (!total) return null;
  const input = num(total.input_tokens);
  const cached = Math.min(input, num(total.cached_input_tokens));
  const write = num(total.cache_write_input_tokens);
  const out: SessionUsage = { inputTokens: input - cached, outputTokens: num(total.output_tokens), cacheReadTokens: cached, cacheWriteTokens: write, costUsd: 0, models: [...models].sort(), priced: models.size === 1 };
  // Turns of different models share one running total, so a cost needs a single model.
  const p = models.size === 1 ? priceOf(out.models[0]) : null;
  if (!p) out.priced = false;
  else out.costUsd = Math.round(((out.inputTokens + write) * p.input + out.outputTokens * p.output + cached * p.cacheRead) / 100) / 10000;
  return out;
}

const dayDir = (root: string, t: number) => {
  const d = new Date(t);
  return path.join(root, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"));
};

const sameDir = (a: string, b: string) => {
  const norm = (p: string) => {
    let r = path.resolve(p);
    try {
      r = fs.realpathSync.native(r);
    } catch {
      // A removed worktree no longer resolves; compare as given.
    }
    return process.platform === "win32" ? r.toLowerCase() : r;
  };
  return norm(a) === norm(b);
};

/**
 * The rollout a Codex run wrote: one that started in `cwd` between the session's start and end.
 * Codex names day folders by local time; the run may cross midnight, so every day it spans is read.
 * When several match (two runs in one folder), the one that started closest after the session wins.
 */
export function findCodexRollout(cwd: string, startedAt: number, endedAt: number, home = process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex")): string | null {
  const root = path.join(home, "sessions");
  const slack = 5_000;
  let best: { file: string; gap: number } | null = null;
  const days = new Set<string>();
  for (let t = startedAt - slack; t <= endedAt + 86_400_000; t += 86_400_000) days.add(dayDir(root, Math.min(t, endedAt + slack)));
  for (const dir of days) {
    let names: string[];
    try {
      names = fs.readdirSync(dir).filter((n) => n.startsWith("rollout-") && n.endsWith(".jsonl"));
    } catch {
      continue;
    }
    for (const n of names) {
      const file = path.join(dir, n);
      let meta: { type?: string; payload?: { cwd?: unknown; timestamp?: unknown } };
      try {
        const fd = fs.openSync(file, "r");
        // The first line (session_meta) carries the full base instructions: read enough of it.
        const buf = Buffer.alloc(256 * 1024);
        const len = fs.readSync(fd, buf, 0, buf.length, 0);
        fs.closeSync(fd);
        const first = buf.subarray(0, len).toString("utf8").split("\n")[0];
        meta = JSON.parse(first);
      } catch {
        continue;
      }
      if (meta.type !== "session_meta" || typeof meta.payload?.cwd !== "string" || typeof meta.payload.timestamp !== "string") continue;
      const at = Date.parse(meta.payload.timestamp);
      if (!Number.isFinite(at) || at < startedAt - slack || at > endedAt + slack) continue;
      if (!sameDir(meta.payload.cwd, cwd)) continue;
      const gap = Math.abs(at - startedAt);
      if (!best || gap < best.gap) best = { file, gap };
    }
  }
  return best?.file ?? null;
}

/** Usage of a finished Codex run, or null when its rollout is not found. */
export function codexSessionUsage(cwd: string, startedAt: number, endedAt: number, home?: string): SessionUsage | null {
  const f = findCodexRollout(cwd, startedAt, endedAt, home);
  return f ? codexRolloutUsage(f) : null;
}

/** Usage in a rollout file, or null when it cannot be read (or has no token count yet). */
export function codexRolloutUsage(f: string): SessionUsage | null {
  try {
    if (fs.statSync(f).size > 200 * 1024 * 1024) return null;
    return usageFromCodexRollout(fs.readFileSync(f, "utf8"));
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
