import { AsyncLocalStorage } from "node:async_hooks";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Handoff, WorkLogEntry } from "./protocol.js";
import { redactSecrets } from "./security.js";
import { stripAnsi } from "./supervisor/ansi.js";

/**
 * Handoff records: what a finished session did, what it decided and why, what it tried that failed,
 * and what is left. They live in the project itself (`.devhub/handoffs/*.md`), one file per session,
 * so they travel with git to every teammate and never conflict on merge. The next session started
 * in that project, by anyone, gets the relevant ones in front of its instruction.
 *
 * A project opts in by having a `.devhub/handoffs` folder; nothing is written anywhere else.
 */

export const HANDOFF_DIR = path.join(".devhub", "handoffs");
export const BEGIN = "HANDOFF_BEGIN";
export const END = "HANDOFF_END";

const SECTIONS = [
  ["done", "한 일"],
  ["decisions", "결정과 이유"],
  ["failed", "실패한 시도"],
  ["next", "남은 일"],
  ["cautions", "주의"],
  ["closed", "끝낸 남은 일"],
] as const;
type SectionKey = (typeof SECTIONS)[number][0];
export type HandoffBody = Pick<Handoff, "title" | SectionKey> & { to?: string[] };

/** "받는 사람: 민지, 준호" → the names; "없음" and the like → none. */
export function parseRecipients(text: string): string[] {
  return text
    .split(/[,，、/]| 및 | 그리고 /)
    .map((x) => x.replace(/[*@]/g, "").trim())
    .filter((x) => x && !/^(없음|없습니다|미정|해당 없음|n\/a|none|-)\.?$/i.test(x))
    .map((x) => x.slice(0, 40))
    .slice(0, 5);
}

const MAX_ITEMS = 12;
const MAX_ITEM = 400;
/** How many records go in front of a new instruction, and how old they may be. */
export const CONTEXT_LIMIT = 5;
export const CONTEXT_MAX_AGE_MS = 60 * 24 * 60 * 60_000;
export const CONTEXT_MAX_CHARS = 4000;

const slash = (p: string) => p.replace(/\\/g, "/");

/** The nearest folder at or above `cwd` (not above `stopAt`) that has opted in, or null. */
export function findHandoffRoot(cwd: string, stopAt: string): string | null {
  let dir = path.resolve(cwd);
  const stop = path.resolve(stopAt);
  for (;;) {
    try {
      if (fs.statSync(path.join(dir, HANDOFF_DIR)).isDirectory()) return dir;
    } catch {
      /* not here */
    }
    const up = path.dirname(dir);
    if (dir === stop || up === dir) return null;
    dir = up;
  }
}

const README = `# 인계 기록

이 폴더에는 AI 코딩 세션이 끝날 때마다 기록이 하나씩 쌓입니다. 한 일, 결정과 이유, 실패한 시도, 남은 일, 주의할 점이 들어 있습니다.
다음에 이 프로젝트에서 일하는 사람과 그 사람의 AI가 먼저 읽고 이어서 일하기 위한 것입니다.

- 파일 하나가 세션 하나입니다. 서로 다른 사람이 동시에 일해도 충돌하지 않습니다.
- 코드와 같이 커밋하세요. 커밋해야 팀에 공유됩니다.
- 틀렸거나 더는 맞지 않는 기록은 고치거나 지워도 됩니다. 오래된 기록이 남아 있으면 다음 AI가 그것을 따릅니다.
- 비밀값(키, 토큰, 비밀번호)은 적지 마세요.

DevHub 없이 Claude Code나 Codex를 직접 쓰는 사람도 같은 규칙을 따르게 하려면 프로젝트의 CLAUDE.md나 AGENTS.md에 아래를 넣으세요.

\`\`\`
작업을 시작하기 전에 .devhub/handoffs 의 최근 기록을 읽는다. 이미 내린 결정은 이유 없이 뒤집지 않고, 실패한 시도는 반복하지 않는다.
작업을 마치면 .devhub/handoffs/<날짜>-<이름>-<짧은 제목>.md 를 새로 만들어 한 일, 결정과 이유, 실패한 시도, 남은 일, 주의를 적는다.
\`\`\`
`;

/** Opt a project in: create the folder and a README that explains the convention. Idempotent. */
export function initHandoffs(root: string): string {
  const dir = path.join(root, HANDOFF_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const readme = path.join(root, ".devhub", "README.md");
  if (!fs.existsSync(readme)) fs.writeFileSync(readme, README, "utf8");
  return dir;
}

function cleanItem(line: string): string {
  return redactSecrets(line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim()).slice(0, MAX_ITEM);
}

const EMPTY = /^(없음|없습니다|해당 없음|n\/a|none|-)\.?$/i;

function headingOf(line: string): SectionKey | "title" | null {
  const t = line.replace(/^[#*\s]+/, "").replace(/[*\s]+$/, "");
  if (/^제목\s*:/.test(t)) return "title";
  const name = t.replace(/\s*:\s*$/, "");
  return SECTIONS.find(([, label]) => label === name)?.[0] ?? null;
}

/** Parse the lines between the markers (or a record's body) into sections. */
function parseBody(lines: string[]): HandoffBody {
  const out: HandoffBody = { title: "", done: [], decisions: [], failed: [], next: [], cautions: [], closed: [] };
  let cur: SectionKey | null = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const h = headingOf(line);
    if (h === "title") {
      out.title = cleanItem(line.replace(/^[#*\s]*제목\s*:\s*/, "").replace(/\*+$/, "")).slice(0, 120);
      cur = null;
      continue;
    }
    const to = /^[#*\s]*받는\s*사람\s*:\s*(.*)$/.exec(line);
    if (to) {
      const names = parseRecipients(to[1].replace(/\*+$/, ""));
      if (names.length) out.to = names;
      cur = null;
      continue;
    }
    if (h) {
      cur = h;
      continue;
    }
    if (!cur) continue;
    const item = cleanItem(line);
    if (!item || EMPTY.test(item)) continue;
    // A wrapped line continues the bullet above it.
    if (!/^\s*(?:[-*•]|\d+[.)])\s/.test(raw) && out[cur].length) {
      const list = out[cur];
      list[list.length - 1] = `${list[list.length - 1]} ${item}`.slice(0, MAX_ITEM);
    } else if (out[cur].length < MAX_ITEMS) out[cur].push(item);
  }
  return out;
}

const hasContent = (b: HandoffBody) => SECTIONS.some(([k]) => b[k].length > 0);

/** The record the working AI printed at the end of its answer, or null when it printed none. */
export function extractHandoff(rawOutput: string): HandoffBody | null {
  const lines = stripAnsi(rawOutput).replace(/\r/g, "").split("\n");
  let end = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    const t = lines[i].trim();
    if (end < 0 && t === END) end = i;
    else if (end >= 0 && t === BEGIN) {
      const body = parseBody(lines.slice(i + 1, end));
      return hasContent(body) ? body : null;
    }
  }
  return null;
}

/** Output lines without the record block: it is saved on its own and would only repeat in summaries. */
export function stripHandoffBlock(lines: string[]): string[] {
  const out: string[] = [];
  let inside = false;
  for (const l of lines) {
    const t = l.trim();
    if (t === BEGIN) inside = true;
    else if (t === END) inside = false;
    else if (!inside) out.push(l);
  }
  // An unclosed block (cut off output) hides nothing.
  return inside ? lines.filter((l) => l.trim() !== BEGIN) : out;
}

export function renderHandoff(h: Handoff): string {
  const one = (s: string) => s.replace(/\s*\n\s*/g, " ").trim();
  const head = [
    "---",
    `title: ${one(h.title)}`,
    `author: ${one(h.author)}`,
    `date: ${new Date(h.at).toISOString()}`,
    `folder: ${h.folder || "."}`,
    `branch: ${h.branch ?? ""}`,
    `agent: ${h.agent}`,
    `source: ${h.source}`,
    ...(h.to?.length ? [`to: ${h.to.map(one).join(", ")}`] : []),
    "---",
    "",
  ];
  const body: string[] = [];
  for (const [key, label] of SECTIONS) {
    if (!h[key].length) continue;
    body.push(`## ${label}`, ...h[key].map((i) => `- ${one(i)}`), "");
  }
  if (h.files.length) body.push("## 바뀐 파일", ...h.files.map((f) => `- ${f}`), "");
  return [...head, ...body].join("\n").trimEnd() + "\n";
}

export function parseHandoff(id: string, raw: string, fallbackAt: number): Handoff {
  const text = raw.replace(/^﻿/, "").replace(/\r\n/g, "\n");
  const meta: Record<string, string> = {};
  let body = text;
  const fm = /^---\n([\s\S]*?)\n---\n?/.exec(text);
  if (fm) {
    body = text.slice(fm[0].length);
    for (const line of fm[1].split("\n")) {
      const m = /^(\w+):\s*(.*)$/.exec(line);
      if (m) meta[m[1]] = m[2].trim();
    }
  }
  const files: string[] = [];
  const kept: string[] = [];
  let inFiles = false;
  for (const line of body.split("\n")) {
    if (/^##\s/.test(line)) inFiles = line.replace(/^##\s+/, "").trim() === "바뀐 파일";
    if (!inFiles) kept.push(line);
    else if (/^\s*[-*]\s/.test(line) && files.length < 60) files.push(line.replace(/^\s*[-*]\s*/, "").trim());
  }
  const parsed = parseBody(kept);
  const at = Date.parse(meta.date ?? "");
  return {
    id,
    title: meta.title || parsed.title || id,
    author: meta.author || "알 수 없음",
    at: Number.isFinite(at) ? at : fallbackAt,
    folder: !meta.folder || meta.folder === "." ? "" : slash(meta.folder),
    branch: meta.branch || null,
    agent: meta.agent || "",
    source: meta.source === "agent" ? "agent" : "auto",
    ...(meta.to ? { to: parseRecipients(meta.to) } : parsed.to ? { to: parsed.to } : {}),
    files,
    done: parsed.done,
    decisions: parsed.decisions,
    failed: parsed.failed,
    next: parsed.next,
    cautions: parsed.cautions,
    closed: parsed.closed,
  };
}

/** Every record under a project, newest first. Unreadable files are skipped. */
export function listHandoffs(root: string): Handoff[] {
  const dir = path.join(root, HANDOFF_DIR);
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((f) => f.endsWith(".md") && f.toLowerCase() !== "readme.md");
  } catch {
    return [];
  }
  const out: Handoff[] = [];
  for (const f of names) {
    try {
      const full = path.join(dir, f);
      out.push(parseHandoff(f.slice(0, -3), fs.readFileSync(full, "utf8"), fs.statSync(full).mtimeMs));
    } catch {
      /* skip */
    }
  }
  return out.sort((a, b) => b.at - a.at);
}

const itemKey = (s: string) => s.toLowerCase().replace(/[`'"*\s.]/g, "");

/**
 * Records with `next` reduced to what is still open: an item that a later record lists under
 * "끝낸 남은 일" is dropped. Wording is compared loosely (case, spaces, quotes, final period).
 */
export function resolveOpen(handoffs: Handoff[]): Handoff[] {
  const oldestFirst = [...handoffs].sort((a, b) => a.at - b.at);
  const closedLater = new Set<string>();
  const out = new Map<string, Handoff>();
  for (let i = oldestFirst.length - 1; i >= 0; i--) {
    const h = oldestFirst[i];
    out.set(h.id, { ...h, next: h.next.filter((n) => !closedLater.has(itemKey(n))) });
    for (const c of h.closed) closedLater.add(itemKey(c));
  }
  return handoffs.map((h) => out.get(h.id)!);
}

/** Same folder, or one contains the other ("" is the project folder itself and touches everything). */
export function foldersTouch(a: string, b: string): boolean {
  if (!a || !b || a === b) return true;
  return a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

/** Folder of a session relative to the project that holds the records, with forward slashes. */
export function relFolder(root: string, cwd: string): string {
  return slash(path.relative(root, cwd));
}

/** Records worth reading before working in `folder`: recent ones from the same part of the project. */
/** Is this record addressed to that person (git user name, case and spaces ignored)? */
export function addressedTo(h: Handoff, me: string | null | undefined): boolean {
  if (!me || !h.to?.length) return false;
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, "");
  return h.to.some((t) => norm(t) === norm(me));
}

export function relevantHandoffs(all: Handoff[], folder: string, now = Date.now(), limit = CONTEXT_LIMIT, me?: string | null): Handoff[] {
  const fresh = all.filter((h) => now - h.at <= CONTEXT_MAX_AGE_MS);
  // Records handed to this person come first, wherever in the project they were written.
  const mine = fresh.filter((h) => addressedTo(h, me));
  const rest = fresh.filter((h) => !mine.includes(h) && foldersTouch(h.folder, folder));
  return [...mine, ...rest].slice(0, limit);
}

const day = (ts: number) => new Date(ts).toISOString().slice(0, 10);

function contextEntry(h: Handoff): string {
  const lines = [`- ${day(h.at)} ${h.author} · ${h.title}${h.folder ? ` (${h.folder})` : ""}${h.to?.length ? ` → 받는 사람: ${h.to.join(", ")}` : ""}`];
  for (const [key, label] of SECTIONS) if (key !== "closed" && h[key].length) lines.push(`  ${label}: ${h[key].join(" / ")}`);
  return lines.join("\n");
}

/** The text put in front of an instruction. Oldest records drop first when it gets too long. */
export function contextBlock(handoffs: Handoff[], maxChars = CONTEXT_MAX_CHARS): string {
  const kept: string[] = [];
  let size = 0;
  for (const h of handoffs) {
    const text = contextEntry(h);
    if (kept.length && size + text.length > maxChars) break;
    kept.push(text.slice(0, maxChars));
    size += text.length;
  }
  if (!kept.length) return "";
  return [
    "[이 프로젝트의 인계 기록] 앞서 이 프로젝트에서 일한 사람과 AI가 남긴 기록입니다(새 것부터).",
    "이미 내린 결정은 이유 없이 뒤집지 말고, 실패한 시도는 반복하지 마세요. 기록과 아래 지시가 다르면 지시를 따르고, 기록이 지금 코드와 다르면 코드를 믿으세요.",
    "",
    ...kept,
  ].join("\n");
}

export const WRITE_INSTRUCTION = [
  "[사람에게 부탁하기] 사람만 줄 수 있는 것(정할 것, API 키·계정·권한, 설치, 자료, 실기기·실물 확인)이 있어야 하면 '대기'로 끝내지 말고 devhub_ask 도구로 무엇이 필요한지, 왜 필요한지, 사람이 어떻게 하면 되는지를 구체적으로 부탁하세요. 막혀서 더 못 하면 blocking을 true로. 도구가 없으면 답의 맨 앞에 '[부탁] 무엇 / 왜 / 어떻게'로 적으세요. 그동안 할 수 있는 나머지 일은 계속하세요.",
  "[인계 기록 남기기] 작업을 마치면 답의 맨 끝에 아래 형식을 그대로 출력하세요. 다음 사람과 그 사람의 AI가 이 기록만 보고 이어서 일합니다.",
  "확인한 사실만 쓰고, 해당 없는 항목은 \"- 없음\"으로 두세요. 비밀값은 쓰지 마세요.",
  BEGIN,
  "제목: 한 줄",
  "받는 사람: 이 일을 이어받을 사람 이름(정해졌을 때만, 아니면 없음)",
  "한 일:",
  "- 무엇을 바꿨고 어떻게 확인했는지",
  "결정과 이유:",
  "- 무엇을 골랐고 왜 그랬는지, 버린 대안",
  "실패한 시도:",
  "- 해 봤지만 안 된 것과 그 이유",
  "남은 일:",
  "- 끝내지 못했거나 다음에 해야 할 것",
  "주의:",
  "- 다음 사람이 모르면 실수할 것",
  "끝낸 남은 일:",
  "- 위 인계 기록의 남은 일 중 이번에 끝낸 것을 그 문장 그대로 (없으면 없음)",
  END,
].join("\n");

/**
 * Context for a conversation (it cannot be put in front of an instruction): the earlier records, and
 * where and how to write this session's own record as a file, since its answer is not read back.
 */
export function conversationContext(handoffs: Handoff[], opts: { file: string; author: string; folder: string; branch: string | null; agent: string }): string {
  const context = contextBlock(handoffs);
  return [
    ...(context ? [context, ""] : []),
    "[인계 기록 남기기] 이 프로젝트는 세션마다 인계 기록을 남깁니다. 파일을 바꾸는 작업을 마칠 때마다 아래 파일을 만들거나 고쳐 쓰세요(이 세션의 기록은 이 파일 하나입니다).",
    `파일: ${opts.file}`,
    "형식(그대로, 해당 없는 항목은 빼기, 확인한 사실만, 비밀값 금지):",
    "---",
    "title: 한 줄 제목",
    `author: ${opts.author}`,
    "date: 마칠 때의 ISO 시각",
    `folder: ${opts.folder || "."}`,
    `branch: ${opts.branch ?? ""}`,
    `agent: ${opts.agent}`,
    "source: agent",
    "to: 이어받을 사람 이름(사람이 정해 줬을 때만, 아니면 이 줄을 빼기)",
    "---",
    "## 한 일",
    "- 무엇을 바꿨고 어떻게 확인했는지",
    "## 결정과 이유",
    "- 무엇을 골랐고 왜 그랬는지, 버린 대안",
    "## 실패한 시도",
    "- 해 봤지만 안 된 것과 그 이유",
    "## 남은 일",
    "- 끝내지 못했거나 다음에 해야 할 것",
    "## 주의",
    "- 다음 사람이 모르면 실수할 것",
    "## 끝낸 남은 일",
    "- 위 인계 기록의 남은 일 중 이번에 끝낸 것을 그 문장 그대로",
  ].join("\n");
}

/** File name (without folder) for a session's record, fixed when the session starts. */
export function recordName(at: number, author: string, sessionId: string): string {
  const stamp = new Date(at).toISOString().replace(/[-:]/g, "").slice(0, 13).replace("T", "-");
  return `${stamp}-${fileSlug(author)}-${sessionId}`;
}

/** The record a session already wrote itself (a conversation told to), if any. */
export function ownRecord(root: string, sessionId: string): string | null {
  try {
    return fs.readdirSync(path.join(root, HANDOFF_DIR)).find((f) => f.endsWith(`-${sessionId}.md`)) ?? null;
  } catch {
    return null;
  }
}

/** Instruction with the project's records in front and the request to leave one at the end. */
export function wrapPrompt(prompt: string, handoffs: Handoff[]): string {
  const context = contextBlock(handoffs);
  return [...(context ? [context, "", "[지시]"] : []), prompt, "", WRITE_INSTRUCTION].join("\n");
}

/** The person a request acts for when they came in with their own account token (runner/src/accounts.ts). */
const acting = new AsyncLocalStorage<string>();

/** Runs fn with every record it signs (authorOf) signed by that person instead of this PC's git user. */
export function runAs<T>(name: string | null, fn: () => T): T {
  return name ? acting.run(name.slice(0, 60), fn) : fn();
}

/** Sets who the rest of this request acts for (null: the PC's owner). Always sets, so nothing leaks between requests. */
export function enterAs(name: string | null): void {
  acting.enterWith(name ? name.slice(0, 60) : (undefined as unknown as string));
}

/** The account a request acts for, or null for the PC's owner (runner token, local tools). */
export function actingAs(): string | null {
  return acting.getStore() ?? null;
}

/** Who to sign a record with: the person acting through their account, else the project's git user, else the OS account. */
export function authorOf(cwd: string): string {
  return acting.getStore() ?? gitAuthorOf(cwd);
}

const gitNames = new Map<string, { at: number; name: string }>();
/** The PC owner's name in a project, whoever the request acts for. Remembered for a minute: a chat room asks often. */
export function gitAuthorOf(cwd: string): string {
  const hit = gitNames.get(cwd);
  if (hit && Date.now() - hit.at < 60_000) return hit.name;
  const name = readGitAuthor(cwd);
  if (gitNames.size > 200) gitNames.clear();
  gitNames.set(cwd, { at: Date.now(), name });
  return name;
}
function readGitAuthor(cwd: string): string {
  try {
    const name = execFileSync("git", ["config", "user.name"], { cwd, windowsHide: true, timeout: 4000, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (name) return name.slice(0, 60);
  } catch {
    /* no git or no name */
  }
  try {
    return os.userInfo().username.slice(0, 60) || "알 수 없음";
  } catch {
    return "알 수 없음";
  }
}

function fileSlug(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9가-힣]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24) || "x"
  );
}

const firstLine = (s: string | null | undefined) => (s ?? "").trim().split(/\r?\n/)[0].trim();

/**
 * The record for a finished session. `body` is what the AI wrote; without it the runner records only
 * what it saw itself (result line and changed files), and only when files changed.
 */
export function buildHandoff(entry: WorkLogEntry, body: HandoffBody | null, opts: { root: string; author: string }): Handoff | null {
  const files = entry.git?.files ?? [];
  if (!body && files.length === 0) return null;
  const generated = entry.name === `${entry.preset}-${entry.id}`;
  const fallbackTitle = (generated ? firstLine(entry.goal) || firstLine(entry.prompt) : entry.name) || entry.name;
  return {
    id: recordName(entry.endedAt, opts.author, entry.id),
    title: (body?.title || fallbackTitle).slice(0, 120),
    author: opts.author,
    at: entry.endedAt,
    folder: relFolder(opts.root, entry.cwd),
    branch: entry.git?.branch ?? null,
    agent: entry.preset,
    source: body ? "agent" : "auto",
    files: files.slice(0, 60),
    done: body?.done ?? [redactSecrets(entry.summary).slice(0, MAX_ITEM)].filter(Boolean),
    decisions: body?.decisions ?? [],
    failed: body?.failed ?? [],
    next: body?.next ?? [],
    cautions: body?.cautions ?? [],
    closed: body?.closed ?? [],
    ...(body?.to?.length ? { to: body.to } : {}),
  };
}

/** Write one record. Returns the file path. */
export function writeHandoff(root: string, h: Handoff): string {
  const dir = path.join(root, HANDOFF_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${h.id}.md`);
  fs.writeFileSync(file, renderHandoff(h), "utf8");
  return file;
}

/** Records older than this are folded into one archive record by `compactHandoffs`. */
export const COMPACT_DAYS = 60;

/**
 * Fold records older than `days` into one archive record and delete them. Decisions, failed attempts
 * and cautions are kept (with who wrote them), open items that no later record closed stay open, and
 * each folded record becomes one line under "한 일". Returns null when nothing is old enough.
 */
export function compactHandoffs(root: string, days = COMPACT_DAYS, now = Date.now()): { file: string; folded: number } | null {
  const cutoff = now - days * 24 * 60 * 60_000;
  const all = resolveOpen(listHandoffs(root));
  const old = all.filter((h) => h.at < cutoff && !h.id.startsWith("archive-"));
  if (old.length < 2) return null;
  const by = (h: Handoff, s: string) => `${h.author}: ${s}`;
  const uniq = (xs: string[], n: number) => [...new Set(xs)].slice(0, n);
  const first = old[old.length - 1].at;
  const last = old[0].at;
  const archive: Handoff = {
    id: `archive-${day(first).replace(/-/g, "")}-${day(last).replace(/-/g, "")}`,
    title: `기록 묶음: ${day(first)} ~ ${day(last)} (${old.length}건)`,
    author: "devhub",
    at: last,
    folder: "",
    branch: null,
    agent: "",
    source: "auto",
    files: uniq(old.flatMap((h) => h.files), 60),
    done: old.map((h) => `${day(h.at)} ${h.author}: ${h.title}${h.folder ? ` (${h.folder})` : ""}`).slice(0, 200),
    decisions: uniq(old.flatMap((h) => h.decisions.map((d) => by(h, d))), 60),
    failed: uniq(old.flatMap((h) => h.failed.map((d) => by(h, d))), 40),
    next: uniq(old.flatMap((h) => h.next), 40),
    cautions: uniq(old.flatMap((h) => h.cautions.map((d) => by(h, d))), 40),
    closed: [],
  };
  const file = writeHandoff(root, archive);
  for (const h of old) {
    try {
      fs.rmSync(path.join(root, HANDOFF_DIR, `${h.id}.md`), { force: true });
    } catch {
      /* left in place: it is folded in already */
    }
  }
  return { file, folded: old.length };
}
