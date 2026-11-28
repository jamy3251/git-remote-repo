import path from "node:path";
import type { Catchup, Handoff, MemoryEntry, WorkLogEntry } from "./protocol.js";

/**
 * "While you were away" (CaCaoTalk's catch-up strip): what happened since a person last looked.
 * Sessions that ended (yours too: they ran while you were away), handoff records others left, team memory proposed or confirmed, and how many
 * sessions wait for a person now. Built from what the runner already has; no model call.
 */

export const CATCHUP_MAX = 30;

export interface CatchupInput {
  since: number;
  now: number;
  /** Who is asking in a folder (git user.name there); their own records and memory are not news to them. */
  me: (root: string) => string | null;
  worklog: WorkLogEntry[];
  handoffs: Array<{ root: string; entries: Handoff[] }>;
  memory: Array<{ root: string; entries: MemoryEntry[] }>;
  waiting: number;
}

const same = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

export function buildCatchup(i: CatchupInput): Catchup {
  const finished = i.worklog
    .filter((e) => e.endedAt > i.since && e.endedAt <= i.now && !e.preset.endsWith("-review"))
    .sort((a, b) => b.endedAt - a.endedAt)
    .slice(0, CATCHUP_MAX)
    .map((e) => ({ id: e.id, name: e.name, status: e.status, author: e.author ?? null, endedAt: e.endedAt, summary: e.summary.slice(0, 200), costUsd: e.usage?.priced ? e.usage.costUsd : null }));
  const handoffs = i.handoffs
    .flatMap((p) => p.entries.filter((h) => h.at > i.since && h.at <= i.now && !same(h.author, i.me(p.root))).map((h) => ({ project: path.basename(p.root), title: h.title, author: h.author, at: h.at, next: h.next.slice(0, 3) })))
    .sort((a, b) => b.at - a.at)
    .slice(0, CATCHUP_MAX);
  const memory = i.memory
    .flatMap((p) =>
      p.entries
        .map((m) => {
          const at = m.state === "proposed" ? m.proposedAt : (m.confirmedAt ?? 0);
          const by = m.state === "proposed" ? m.proposedBy : (m.confirmedBy ?? "");
          return { project: path.basename(p.root), root: p.root, id: m.id, text: m.text, state: m.state, by, at };
        })
        // Memory dates are kept by day, so anything from the day of `since` on counts.
        .filter((m) => m.at >= dayStart(i.since) && m.at <= i.now && m.state !== "rejected" && !same(m.by, i.me(p.root))),
    )
    .sort((a, b) => b.at - a.at)
    .slice(0, CATCHUP_MAX);
  const lines: string[] = [];
  if (finished.length) {
    const failed = finished.filter((f) => f.status !== "exited").length;
    lines.push(`끝난 세션 ${finished.length}개${failed ? `(실패·중단 ${failed})` : ""}`);
  }
  if (handoffs.length) lines.push(`다른 사람 인계 기록 ${handoffs.length}개`);
  const toConfirm = memory.filter((m) => m.state === "proposed").length;
  if (toConfirm) lines.push(`확인할 팀 기억 ${toConfirm}개`);
  if (memory.length - toConfirm) lines.push(`새로 확정된 팀 기억 ${memory.length - toConfirm}개`);
  if (i.waiting) lines.push(`지금 사람을 기다리는 세션 ${i.waiting}개`);
  return { since: i.since, until: i.now, finished, handoffs, memory, waiting: i.waiting, text: lines.join(" · ") };
}

function dayStart(ms: number): number {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}
