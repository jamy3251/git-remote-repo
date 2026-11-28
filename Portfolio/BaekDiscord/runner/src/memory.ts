import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { MemoryEntry, MemoryKind } from "./protocol.js";
import { RunnerError } from "./errors.js";
import { redactSecrets } from "./security.js";

/**
 * Team memory: short facts the team agreed on (a decision, a fact about the code, a work rule, a term),
 * kept in `.devhub/memory.md` so it travels with the project through git.
 *
 * Borrowed from CaCaoTalk's team memory: an entry counts only after someone other than its proposer
 * confirms it, so one person (or one AI) cannot quietly teach every later session something wrong.
 * Only confirmed entries reach the AIs (PM, supervisor, sessions). A confirmed entry comes up for review
 * after REVIEW_DAYS and stops reaching the AIs until a person confirms it again. Two entries on the same
 * topic with different contents are a conflict; confirming one sets the others aside.
 */

export const MEMORY_FILE = path.join(".devhub", "memory.md");
export const REVIEW_DAYS = 90;
const MAX_ENTRIES = 200;
const DAY = 24 * 60 * 60_000;
/** Who proposes entries the PM AI drew from a review or a decision. */
export const PM_AUTHOR = "PM AI";

export const KIND_LABEL: Record<MemoryKind, string> = { decision: "결정", fact: "사실", rule: "규칙", term: "용어" };
const KIND_OF: Record<string, MemoryKind> = Object.fromEntries(Object.entries(KIND_LABEL).map(([k, v]) => [v, k as MemoryKind]));
const STATE_LABEL: Record<MemoryEntry["state"], string> = { proposed: "제안", confirmed: "확정", rejected: "거절" };
const STATE_OF: Record<string, MemoryEntry["state"]> = Object.fromEntries(Object.entries(STATE_LABEL).map(([k, v]) => [v, k as MemoryEntry["state"]]));

const HEADER = `# 팀 기억

팀이 합의한 결정·사실·규칙·용어입니다. 제안한 사람이 아닌 다른 사람이 확정해야 AI(PM, 슈퍼바이저, 작업 세션)에게 전해집니다.
확정한 뒤 ${REVIEW_DAYS}일이 지나면 다시 확인할 때까지 AI에게 전하지 않습니다. DevHub 관제 화면 PM 카드의 "팀 기억"에서 다루세요.
`;

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const parseDay = (s: string): number | null => {
  const t = Date.parse(`${s.trim()}T00:00:00Z`);
  return Number.isFinite(t) ? t : null;
};
const oneLine = (s: string, n: number) => s.replace(/\s+/g, " ").trim().slice(0, n);
/** Names compared as people would: case and spacing do not make someone else. */
const samePerson = (a: string | null, b: string | null) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

export function renderMemory(entries: MemoryEntry[]): string {
  const out = [HEADER];
  for (const e of entries) {
    out.push(`## ${e.id} · ${KIND_LABEL[e.kind]} · ${STATE_LABEL[e.state]}`);
    if (e.topic) out.push(`주제: ${e.topic}`);
    out.push(`내용: ${e.text}`);
    if (e.source) out.push(`출처: ${e.source}`);
    out.push(`제안: ${e.proposedBy} · ${day(e.proposedAt)}`);
    if (e.confirmedBy && e.confirmedAt) out.push(`${e.state === "rejected" ? "거절" : "확인"}: ${e.confirmedBy} · ${day(e.confirmedAt)}`);
    if (e.reviewBy) out.push(`다시 볼 날: ${day(e.reviewBy)}`);
    out.push("");
  }
  return out.join("\n");
}

/** Read entries back; a hand-edited block that lost its content line is skipped rather than guessed. */
export function parseMemory(raw: string): MemoryEntry[] {
  const out: MemoryEntry[] = [];
  for (const block of raw.split(/^## /m).slice(1)) {
    const lines = block.split(/\r?\n/);
    const head = lines[0].split("·").map((s) => s.trim());
    const id = head[0];
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id ?? "")) continue;
    const field = (name: string) => {
      const l = lines.find((x) => x.startsWith(`${name}:`));
      return l ? l.slice(name.length + 1).trim() : "";
    };
    const text = field("내용");
    if (!text) continue;
    const by = (v: string) => {
      const [who, when] = v.split("·").map((s) => s.trim());
      return { who: who || null, at: when ? parseDay(when) : null };
    };
    const proposed = by(field("제안"));
    const decided = by(field("확인") || field("거절"));
    out.push({
      id,
      kind: KIND_OF[head[1]] ?? "fact",
      state: STATE_OF[head[2]] ?? "proposed",
      topic: field("주제"),
      text,
      source: field("출처") || null,
      proposedBy: proposed.who ?? "알 수 없음",
      proposedAt: proposed.at ?? 0,
      confirmedBy: decided.who,
      confirmedAt: decided.at,
      reviewBy: parseDay(field("다시 볼 날")),
    });
  }
  return out;
}

export function readMemory(root: string): MemoryEntry[] {
  try {
    return parseMemory(fs.readFileSync(path.join(root, MEMORY_FILE), "utf8"));
  } catch {
    return [];
  }
}

export function writeMemory(root: string, entries: MemoryEntry[]): void {
  const file = path.join(root, MEMORY_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Rejected entries go first when the file gets long; what the team still uses stays.
  let keep = entries;
  if (keep.length > MAX_ENTRIES) {
    const drop = keep.length - MAX_ENTRIES;
    const rejected = new Set(keep.filter((e) => e.state === "rejected").slice(0, drop).map((e) => e.id));
    keep = keep.filter((e) => !rejected.has(e.id)).slice(-MAX_ENTRIES);
  }
  fs.writeFileSync(file, renderMemory(keep), "utf8");
}

export function isStale(e: MemoryEntry, now = Date.now()): boolean {
  return e.state === "confirmed" && e.reviewBy !== null && e.reviewBy < now;
}

/** Topics with more than one live (not rejected) entry saying different things. */
export function conflicts(entries: MemoryEntry[]): Map<string, string[]> {
  const byTopic = new Map<string, MemoryEntry[]>();
  for (const e of entries) {
    if (e.state === "rejected" || !e.topic) continue;
    const k = e.topic.trim().toLowerCase();
    byTopic.set(k, [...(byTopic.get(k) ?? []), e]);
  }
  const out = new Map<string, string[]>();
  for (const [k, list] of byTopic) if (new Set(list.map((e) => e.text)).size > 1) out.set(k, list.map((e) => e.id));
  return out;
}

export interface MemoryInput {
  kind?: unknown;
  topic?: unknown;
  text?: unknown;
  source?: unknown;
}

export function cleanInput(i: MemoryInput): { kind: MemoryKind; topic: string; text: string; source: string | null } | null {
  const text = typeof i.text === "string" ? oneLine(redactSecrets(i.text), 400) : "";
  if (!text) return null;
  const kind = typeof i.kind === "string" && i.kind in KIND_LABEL ? (i.kind as MemoryKind) : typeof i.kind === "string" && KIND_OF[i.kind] ? KIND_OF[i.kind] : "fact";
  // "·" separates fields in the heading and the by-lines; keep it out of free text that lands there.
  const topic = typeof i.topic === "string" ? oneLine(i.topic, 60).replace(/·/g, "-") : "";
  const source = typeof i.source === "string" && i.source.trim() ? oneLine(i.source, 200) : null;
  return { kind, topic, text, source };
}

/** Propose an entry. The same content proposed again (live) returns the existing one. */
export function proposeMemory(root: string, input: MemoryInput, by: string, now = Date.now()): MemoryEntry {
  const c = cleanInput(input);
  if (!c) throw new RunnerError("bad_request", "기억할 내용을 쓰세요");
  const entries = readMemory(root);
  const same = entries.find((e) => e.state !== "rejected" && e.text === c.text);
  if (same) return same;
  const e: MemoryEntry = { id: `m-${randomUUID().slice(0, 6)}`, ...c, state: "proposed", proposedBy: oneLine(by, 60).replace(/·/g, "-") || "알 수 없음", proposedAt: now, confirmedBy: null, confirmedAt: null, reviewBy: null };
  writeMemory(root, [...entries, e]);
  return e;
}

/**
 * A person confirms an entry (or confirms a stale one again). The proposer cannot confirm their own:
 * that is the whole point. Confirming one entry of a conflicting topic sets the others aside.
 */
export function confirmMemory(root: string, id: string, by: string, now = Date.now()): MemoryEntry {
  const entries = readMemory(root);
  const e = entries.find((x) => x.id === id);
  if (!e) throw new RunnerError("not_found", `기억 ${id} 없음`);
  if (e.state === "rejected") throw new RunnerError("bad_request", "거절한 기억입니다. 다시 제안하세요");
  if (e.state === "proposed" && samePerson(e.proposedBy, by)) throw new RunnerError("bad_request", "제안한 사람은 확정할 수 없습니다. 다른 사람이 확인해야 합니다");
  e.state = "confirmed";
  e.confirmedBy = oneLine(by, 60).replace(/·/g, "-");
  e.confirmedAt = now;
  e.reviewBy = now + REVIEW_DAYS * DAY;
  if (e.topic) {
    const k = e.topic.trim().toLowerCase();
    for (const o of entries) {
      if (o.id === e.id || o.state === "rejected" || o.topic.trim().toLowerCase() !== k || o.text === e.text) continue;
      o.state = "rejected";
      o.confirmedBy = e.confirmedBy;
      o.confirmedAt = now;
      o.reviewBy = null;
    }
  }
  writeMemory(root, entries);
  return e;
}

export function rejectMemory(root: string, id: string, by: string, now = Date.now()): MemoryEntry {
  const entries = readMemory(root);
  const e = entries.find((x) => x.id === id);
  if (!e) throw new RunnerError("not_found", `기억 ${id} 없음`);
  e.state = "rejected";
  e.confirmedBy = oneLine(by, 60).replace(/·/g, "-");
  e.confirmedAt = now;
  e.reviewBy = null;
  writeMemory(root, entries);
  return e;
}

/** What the AIs get: confirmed, not due for review, as short lines. Empty when there is nothing. */
export function memoryContext(entries: MemoryEntry[], now = Date.now(), maxChars = 3000): string {
  const live = entries.filter((e) => e.state === "confirmed" && !isStale(e, now));
  if (!live.length) return "";
  const lines: string[] = [];
  let used = 0;
  // Newest confirmations first, so a long memory keeps what was agreed most recently.
  for (const e of [...live].sort((a, b) => (b.confirmedAt ?? 0) - (a.confirmedAt ?? 0))) {
    const l = `- [${KIND_LABEL[e.kind]}] ${e.topic ? `${e.topic}: ` : ""}${e.text}`;
    if (used + l.length > maxChars) break;
    lines.push(l);
    used += l.length + 1;
  }
  return lines.join("\n");
}

/** The memory block put in front of a session's instruction (or a conversation's start). */
export function memoryBlock(entries: MemoryEntry[], now = Date.now()): string {
  const ctx = memoryContext(entries, now, 2000);
  return ctx ? `## 팀 기억 (팀이 확정한 것, 지켜 주세요)\n${ctx}\n` : "";
}
