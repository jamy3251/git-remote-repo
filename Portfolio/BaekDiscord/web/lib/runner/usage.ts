import type { SessionUsage, WorkLogEntry } from "./protocol";

/** All tokens a session read or wrote (cache reads included: they are most of a long session). */
export function totalTokens(u: SessionUsage): number {
  return u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens;
}

export function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(n);
}

export function fmtUsd(n: number): string {
  if (n === 0) return "$0";
  if (n < 0.01) return "<$0.01";
  return `$${n < 10 ? n.toFixed(2) : n.toFixed(0)}`;
}

/** "12k 토큰 · $0.42" (cost left out when a model had no price). */
export function usageText(u: SessionUsage): string {
  return `${fmtTokens(totalTokens(u))} 토큰${u.priced || u.costUsd > 0 ? ` · ${u.priced ? "" : "최소 "}${fmtUsd(u.costUsd)}` : ""}`;
}

export interface UsageBucket {
  sessions: number;
  tokens: number;
  costUsd: number;
  priced: boolean;
}

const empty = (): UsageBucket => ({ sessions: 0, tokens: 0, costUsd: 0, priced: true });

function add(b: UsageBucket, u: SessionUsage): void {
  b.sessions += 1;
  b.tokens += totalTokens(u);
  b.costUsd += u.costUsd;
  b.priced &&= u.priced;
}

/** Today, the last 7 days, and the last 7 days by person, from entries that carry usage. */
export function usageTotals(entries: WorkLogEntry[], now: number): { today: UsageBucket; week: UsageBucket; byAuthor: Array<{ author: string } & UsageBucket> } | null {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const weekAgo = now - 7 * 24 * 60 * 60_000;
  const today = empty();
  const week = empty();
  const people = new Map<string, UsageBucket>();
  for (const e of entries) {
    if (!e.usage || e.endedAt < weekAgo) continue;
    add(week, e.usage);
    if (e.endedAt >= start.getTime()) add(today, e.usage);
    const who = e.author || "알 수 없음";
    const b = people.get(who) ?? empty();
    add(b, e.usage);
    people.set(who, b);
  }
  if (!week.sessions) return null;
  const byAuthor = [...people.entries()].map(([author, b]) => ({ author, ...b })).sort((a, b) => b.costUsd - a.costUsd || b.tokens - a.tokens);
  return { today, week, byAuthor };
}

/** The last `days` days, oldest first, each with its sessions' estimated cost (days without any are 0). */
export function dailyUsage(entries: WorkLogEntry[], now: number, days = 14): Array<{ day: string; at: number; costUsd: number; tokens: number; sessions: number }> {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const out = Array.from({ length: days }, (_, i) => {
    const d = new Date(start);
    d.setDate(d.getDate() - (days - 1 - i));
    return { day: `${d.getMonth() + 1}/${d.getDate()}`, at: d.getTime(), costUsd: 0, tokens: 0, sessions: 0 };
  });
  for (const e of entries) {
    if (!e.usage) continue;
    for (let i = out.length - 1; i >= 0; i--) {
      if (e.endedAt >= out[i].at) {
        if (i === out.length - 1 || e.endedAt < out[i + 1].at) {
          out[i].costUsd += e.usage.costUsd;
          out[i].tokens += totalTokens(e.usage);
          out[i].sessions += 1;
        }
        break;
      }
    }
  }
  return out;
}
