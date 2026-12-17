import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { WorkLogEntry } from "./protocol.js";
import type { ActivityLog } from "./activity.js";
import { redactSecrets } from "./security.js";

/**
 * 나를 배우는 에이전트 (docs/designs/devhub-library-agents.md 5절).
 *
 * - usageProfile: how this person works, from the activity log and the work log (this PC only).
 * - patchNotes: what changed in the tools they use, from public changelogs (fetched, never sent to).
 * - matchNotes: the changes that touch what they actually use.
 * - MeNotes: lines about the person, proposed from the profile, kept only when the person confirms them;
 *   promptBlock() puts the confirmed lines in front of session prompts, like team memory.
 */

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

const DAY = 86_400_000;

export interface UsageProfile {
  days: number;
  from: number;
  to: number;
  sessions: number;
  sessionsPerDay: number;
  /** Activity kinds, most used first. */
  features: Array<{ kind: string; count: number }>;
  presets: Array<{ preset: string; count: number; failed: number }>;
  /** 24 slots, local hour of session starts and activity. */
  hours: number[];
  /** The busiest stretch of hours, e.g. [22, 1] (wraps past midnight). */
  peak: [number, number] | null;
  failures: Array<{ kind: string; count: number }>;
  folders: Array<{ folder: string; count: number }>;
  words: Array<{ word: string; count: number }>;
}

const STOP = new Set(["the", "and", "for", "with", "this", "that", "from", "into", "you", "please", "해줘", "해주세요", "그리고", "이거", "있는", "하는", "합니다", "주세요", "좀", "것", "수", "더", "등", "및"]);

function top<T extends string>(m: Map<T, number>, n: number): Array<[T, number]> {
  return [...m.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).slice(0, n);
}
const bump = <K>(m: Map<K, number>, k: K, by = 1) => m.set(k, (m.get(k) ?? 0) + by);

/** Why a session failed, in a few buckets the person can act on. */
export function failureKind(w: Pick<WorkLogEntry, "status" | "exitCode" | "stopReason" | "tail">): string | null {
  if (w.status === "exited" && w.exitCode === 0) return null;
  const tail = (w.tail ?? []).join("\n").toLowerCase();
  if (w.stopReason) return /token|토큰/.test(w.stopReason) ? "토큰 상한" : /time|시간/.test(w.stopReason) ? "시간 제한" : "러너가 멈춤";
  if (w.status === "killed") return "사람이 멈춤";
  if (/rate.?limit|429|usage limit/.test(tail)) return "사용 한도";
  if (/permission|denied|권한/.test(tail)) return "권한 거절";
  if (/test.*fail|failed.*test|assertion|✗|× /.test(tail)) return "시험 실패";
  if (/error ts\d+|typeerror|syntaxerror|cannot find module/.test(tail)) return "빌드·타입 오류";
  if (/timeout|timed out/.test(tail)) return "시간 초과";
  return "기타 오류";
}

/** Folder two levels under the project the session worked in. */
function folderOf(file: string): string {
  const parts = file.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts.length <= 1 ? "(맨 위)" : parts.slice(0, Math.min(2, parts.length - 1)).join("/");
}

export function usageProfile(o: { activity?: ActivityLog | null; worklog: WorkLogEntry[]; now?: number; days?: number }): UsageProfile {
  const now = o.now ?? Date.now();
  const days = o.days ?? 30;
  const from = now - days * DAY;
  const work = o.worklog.filter((w) => w.startedAt >= from && w.startedAt <= now);
  const features = new Map<string, number>();
  const presets = new Map<string, { count: number; failed: number }>();
  const hours = new Array<number>(24).fill(0);
  const failures = new Map<string, number>();
  const folders = new Map<string, number>();
  const words = new Map<string, number>();
  for (const a of o.activity?.query({ from, to: now, limit: 5000 }) ?? []) {
    bump(features, a.kind);
    hours[new Date(a.at).getHours()]++;
    if (a.result === "fail") bump(failures, a.kind);
  }
  for (const w of work) {
    const p = presets.get(w.preset) ?? { count: 0, failed: 0 };
    p.count++;
    const fk = failureKind(w);
    if (fk) {
      p.failed++;
      bump(failures, `${w.preset}: ${fk}`);
    }
    presets.set(w.preset, p);
    hours[new Date(w.startedAt).getHours()] += 2; // a session says more about working hours than a click
    for (const f of w.git?.files ?? []) bump(folders, `${path.basename(w.worktree?.original ?? w.cwd)}/${folderOf(f)}`);
    const text = `${w.goal ?? ""} ${w.prompt ?? ""}`.slice(0, 2000).toLowerCase();
    for (const m of text.matchAll(/[a-z][a-z0-9_-]{2,30}|[가-힣]{2,12}/g)) if (!STOP.has(m[0])) bump(words, m[0]);
  }
  // Busiest window of 3 hours (wrapping), widened while the next hour is still busy.
  let peak: [number, number] | null = null;
  const total = hours.reduce((a, b) => a + b, 0);
  if (total >= 5) {
    let best = -1;
    let at = 0;
    for (let h = 0; h < 24; h++) {
      const s = hours[h] + hours[(h + 1) % 24] + hours[(h + 2) % 24];
      if (s > best) {
        best = s;
        at = h;
      }
    }
    peak = [at, (at + 3) % 24];
  }
  return {
    days,
    from,
    to: now,
    sessions: work.length,
    sessionsPerDay: Math.round((work.length / days) * 10) / 10,
    features: top(features, 12).map(([kind, count]) => ({ kind, count })),
    presets: [...presets.entries()].sort((a, b) => b[1].count - a[1].count).map(([preset, v]) => ({ preset, ...v })),
    hours,
    peak,
    failures: top(failures, 8).map(([kind, count]) => ({ kind, count })),
    folders: top(folders, 8).map(([folder, count]) => ({ folder, count })),
    words: top(words, 15).filter(([, c]) => c >= 2).map(([word, count]) => ({ word, count })),
  };
}

// ---------------------------------------------------------------- patch notes

export interface PatchNote {
  tool: "claude-code" | "codex";
  version: string;
  at: number | null;
  url: string;
  lines: string[];
}

export const CLAUDE_CHANGELOG = "https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md";
export const CODEX_RELEASES = "https://github.com/openai/codex/releases.atom";

async function getText(f: Fetch, url: string, ms = 10_000): Promise<string> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await f(url, { signal: ctl.signal, headers: { accept: "text/plain, application/atom+xml, */*" } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.text();
  } finally {
    clearTimeout(t);
  }
}

/** "## 2.1.3" sections of the Claude Code changelog, newest first, bullet lines only. */
export function parseChangelog(md: string, max = 15): PatchNote[] {
  const out: PatchNote[] = [];
  let cur: PatchNote | null = null;
  for (const raw of md.replace(/\r/g, "").split("\n")) {
    const h = /^##\s+\[?v?(\d+\.\d+\.\d+[\w.-]*)\]?(.*)$/.exec(raw);
    if (h) {
      if (out.length >= max) break;
      const date = /(\d{4}-\d{2}-\d{2})/.exec(h[2])?.[1];
      cur = { tool: "claude-code", version: h[1], at: date ? Date.parse(date) : null, url: `https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md`, lines: [] };
      out.push(cur);
      continue;
    }
    const b = /^\s*[-*]\s+(.+)$/.exec(raw);
    if (cur && b && cur.lines.length < 40) cur.lines.push(b[1].trim().slice(0, 300));
  }
  return out;
}

const xmlText = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");

/** Codex releases atom: one note per entry; the content's list items become lines. */
export function parseReleasesAtom(xml: string, max = 10): PatchNote[] {
  const out: PatchNote[] = [];
  for (const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    if (out.length >= max) break;
    const e = m[1];
    const title = xmlText(/<title[^>]*>([\s\S]*?)<\/title>/.exec(e)?.[1] ?? "").trim();
    const link = /<link[^>]*href="([^"]+)"/.exec(e)?.[1] ?? "https://github.com/openai/codex/releases";
    const updated = /<updated>([^<]+)<\/updated>/.exec(e)?.[1];
    const content = (/<content[^>]*>([\s\S]*?)<\/content>/.exec(e)?.[1] ?? "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    const items = [...content.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((x) => xmlText(x[1]).replace(/\s+/g, " ").trim()).filter(Boolean);
    const lines = items.length ? items : xmlText(content).split(/\n+/).map((l) => l.trim()).filter((l) => l.length > 8);
    const version = /(\d+\.\d+\.\d+[\w.-]*)/.exec(title)?.[1] ?? title;
    out.push({ tool: "codex", version, at: updated ? Date.parse(updated) : null, url: link, lines: lines.slice(0, 40).map((l) => l.slice(0, 300)) });
  }
  return out;
}

export interface PatchNotesResult {
  at: number;
  notes: PatchNote[];
  sources: Array<{ name: string; ok: boolean; count: number; error: string | null }>;
}

/** Both changelogs; one failing does not stop the other. Only public URLs, nothing about the user is sent. */
export async function patchNotes(f: Fetch, now = Date.now()): Promise<PatchNotesResult> {
  const sources: PatchNotesResult["sources"] = [];
  const notes: PatchNote[] = [];
  const pull = async (name: string, url: string, parse: (t: string) => PatchNote[]) => {
    try {
      const got = parse(await getText(f, url));
      notes.push(...got);
      sources.push({ name, ok: true, count: got.length, error: null });
    } catch (e) {
      sources.push({ name, ok: false, count: 0, error: (e as Error).message.slice(0, 200) });
    }
  };
  await Promise.all([pull("Claude Code", CLAUDE_CHANGELOG, (t) => parseChangelog(t)), pull("Codex", CODEX_RELEASES, (t) => parseReleasesAtom(t))]);
  return { at: now, notes, sources };
}

/** What a changelog line is about, and what in the user's usage makes it relevant. */
const TOPICS: Array<{ re: RegExp; topic: string; uses: (p: UsageProfile) => boolean; why: string }> = [
  { re: /\bhooks?\b/i, topic: "hook", uses: (p) => p.features.some((f) => f.kind.startsWith("hook")) || p.sessions > 0, why: "DevHub가 세션 신호를 hook으로 받습니다" },
  { re: /\bmcp\b/i, topic: "MCP", uses: (p) => p.features.some((f) => /claim|tell|mcp|knowledge/.test(f.kind)) || p.sessions > 0, why: "작업반·관제 도구를 MCP로 씁니다" },
  { re: /worktree/i, topic: "worktree", uses: (p) => p.features.some((f) => f.kind.startsWith("worktree")) || p.presets.length > 0, why: "격리된 작업 공간을 씁니다" },
  { re: /permission|allow ?list|sandbox|approval/i, topic: "권한", uses: (p) => p.failures.some((f) => f.kind.includes("권한")) || p.sessions > 0, why: "권한 질문·허용 목록에 걸린 적이 있습니다" },
  { re: /rate.?limit|usage limit|quota|token/i, topic: "사용 한도", uses: (p) => p.failures.some((f) => /한도|토큰/.test(f.kind)), why: "사용 한도·토큰 상한으로 멈춘 세션이 있습니다" },
  { re: /\bresume\b|continue|session/i, topic: "이어하기", uses: (p) => p.features.some((f) => /resume|takeover|session/.test(f.kind)), why: "세션 이어받기를 씁니다" },
  { re: /windows|powershell|conpty|wsl/i, topic: "Windows", uses: () => process.platform === "win32", why: "이 PC가 Windows입니다" },
  { re: /\bmodel\b|opus|sonnet|haiku|gpt-|o\d\b/i, topic: "모델", uses: (p) => p.sessions > 0, why: "세션마다 모델을 고릅니다" },
  { re: /test|vitest|jest/i, topic: "시험", uses: (p) => p.failures.some((f) => f.kind.includes("시험")), why: "시험 실패로 끝난 세션이 있습니다" },
  { re: /\bstatus ?line|statusline|output style|plan mode/i, topic: "화면", uses: (p) => p.sessions > 0, why: "터미널 세션을 띄워 씁니다" },
];

export interface NoteMatch {
  tool: PatchNote["tool"];
  version: string;
  at: number | null;
  url: string;
  line: string;
  topic: string;
  why: string;
}

/** Changelog lines that touch what this person uses, newest first, at most `max`. */
export function matchNotes(profile: UsageProfile, notes: PatchNote[], max = 10): NoteMatch[] {
  const usesTool = (t: PatchNote["tool"]) => {
    const want = t === "codex" ? /codex/ : /claude/;
    return profile.presets.length === 0 || profile.presets.some((p) => want.test(p.preset));
  };
  const out: NoteMatch[] = [];
  const sorted = [...notes].sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  for (const n of sorted) {
    if (!usesTool(n.tool)) continue;
    for (const line of n.lines) {
      const t = TOPICS.find((x) => x.re.test(line) && x.uses(profile));
      if (!t) continue;
      const tool = n.tool === "codex" ? "Codex" : "Claude Code";
      out.push({ tool: n.tool, version: n.version, at: n.at, url: n.url, line, topic: t.topic, why: `${tool} ${n.version}의 ${t.topic} 변경 · ${t.why}` });
      if (out.length >= max) return out;
    }
  }
  return out;
}

// ---------------------------------------------------------------- notes about me

export interface MeNote {
  id: string;
  text: string;
  /** Where it came from: "사용 분석" or "사람". */
  source: string;
  state: "proposed" | "confirmed" | "rejected";
  proposedAt: number;
  decidedAt: number | null;
}

const PROMPT_MAX = 1200;

/** Lines the profile suggests; the person keeps, edits or drops each. */
export function proposalsFrom(p: UsageProfile): string[] {
  const out: string[] = [];
  if (p.peak) out.push(`주로 ${p.peak[0]}시~${p.peak[1]}시에 작업한다`);
  const fav = p.presets[0];
  if (fav && fav.count >= 3) out.push(`가장 많이 쓰는 에이전트: ${fav.preset} (${p.days}일에 ${fav.count}번)`);
  const worst = p.presets.filter((x) => x.count >= 3).sort((a, b) => b.failed / b.count - a.failed / a.count)[0];
  if (worst && worst.failed / worst.count >= 0.3) {
    const kinds = p.failures.filter((f) => f.kind.startsWith(`${worst.preset}:`)).slice(0, 2).map((f) => f.kind.split(": ")[1]);
    out.push(`${worst.preset} 실패가 잦다(${worst.failed}/${worst.count})${kinds.length ? `: ${kinds.join(", ")}` : ""}`);
  }
  if (p.folders.length) out.push(`자주 고치는 곳: ${p.folders.slice(0, 3).map((f) => f.folder).join(", ")}`);
  if (p.words.length >= 3) out.push(`지시에 자주 쓰는 말: ${p.words.slice(0, 6).map((w) => w.word).join(", ")}`);
  return out;
}

export class MeNotes {
  constructor(private readonly file: string, private readonly now: () => number = Date.now) {}

  list(): MeNote[] {
    try {
      const j = JSON.parse(fs.readFileSync(this.file, "utf8")) as { notes?: MeNote[] };
      return Array.isArray(j.notes) ? j.notes : [];
    } catch {
      return [];
    }
  }

  private write(notes: MeNote[]): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ notes }, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  /** Adds lines not already there (proposed, confirmed or rejected: a dropped line is not proposed again). */
  propose(lines: string[], source = "사용 분석"): MeNote[] {
    const notes = this.list();
    const seen = new Set(notes.map((n) => n.text.replace(/\(.*?\)/g, "").trim()));
    const added: MeNote[] = [];
    for (const raw of lines) {
      const text = redactSecrets(String(raw).replace(/\s+/g, " ").trim()).slice(0, 200);
      if (!text || seen.has(text.replace(/\(.*?\)/g, "").trim())) continue;
      seen.add(text.replace(/\(.*?\)/g, "").trim());
      const n: MeNote = { id: `me-${crypto.randomBytes(4).toString("hex")}`, text, source, state: source === "사람" ? "confirmed" : "proposed", proposedAt: this.now(), decidedAt: source === "사람" ? this.now() : null };
      notes.push(n);
      added.push(n);
    }
    if (added.length) this.write(notes);
    return added;
  }

  private set(id: string, f: (n: MeNote) => void): MeNote {
    const notes = this.list();
    const n = notes.find((x) => x.id === id);
    if (!n) throw new Error("그 메모가 없습니다");
    f(n);
    this.write(notes);
    return n;
  }

  confirm(id: string): MeNote {
    return this.set(id, (n) => ((n.state = "confirmed"), (n.decidedAt = this.now())));
  }

  reject(id: string): MeNote {
    return this.set(id, (n) => ((n.state = "rejected"), (n.decidedAt = this.now())));
  }

  /** The person's own wording; an edit is a confirmation. */
  edit(id: string, text: string): MeNote {
    const t = redactSecrets(String(text).replace(/\s+/g, " ").trim()).slice(0, 200);
    if (!t) throw new Error("빈 메모는 저장하지 않습니다");
    return this.set(id, (n) => ((n.text = t), (n.state = "confirmed"), (n.decidedAt = this.now())));
  }

  /** Confirmed lines only, for the front of a session prompt. Empty when nothing is confirmed. */
  promptBlock(max = PROMPT_MAX): string {
    const lines = this.list()
      .filter((n) => n.state === "confirmed")
      .map((n) => `- ${n.text}`);
    if (!lines.length) return "";
    const head = "[이 사람의 작업 방식 (본인이 확인한 메모)]";
    const out: string[] = [head];
    let len = head.length;
    for (const l of lines) {
      if (len + l.length + 1 > max) break;
      out.push(l);
      len += l.length + 1;
    }
    return out.join("\n");
  }
}
