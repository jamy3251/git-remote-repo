import { CLAUDE_MODEL, EFFORT, depthOfModel, type Depth } from "./modelpick.js";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { contextBlock, findHandoffRoot, listHandoffs, resolveOpen } from "./handoff.js";
import { memoryContext, readMemory } from "./memory.js";
import { redactSecrets } from "./security.js";

/**
 * Taking over another AI's work as it stands (docs/takeover.md).
 *
 * Every conversation an AI CLI had on this PC is on disk: Claude Code keeps `~/.claude/projects/<folder>/<id>.jsonl`,
 * Codex `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` — DevHub's sessions and the ones started by hand in a terminal
 * alike. A takeover reads one of them, gathers what the next AI needs (what was asked, what was answered, the files
 * touched, the commands run, the last turns word for word), adds the memory both kinds of AI keep (CLAUDE.md and
 * Claude's project memory, AGENTS.md, GEMINI.md, DevHub's team memory and handoff records) and the repository as it is
 * now, and writes it to `.devhub/takeover/<name>.md` in the project. Then:
 *
 * - the same AI goes on with its own conversation (`claude --resume <id>`, `codex resume <id>`): nothing is lost;
 * - another AI starts with a first message that points at that file.
 */

export type ConvAgent = "claude" | "codex";

export interface ConvSummary {
  agent: ConvAgent;
  id: string;
  file: string;
  cwd: string;
  title: string;
  firstPrompt: string;
  lastPrompt: string;
  startedAt: number;
  updatedAt: number;
  bytes: number;
  /** a run-once call (`claude -p`, `codex exec`): DevHub's own helpers among them */
  oneOff: boolean;
  /** The model and thinking effort of its last turns, when the transcript says. */
  model?: string | null;
  effort?: string | null;
}

export interface ConvTurn {
  /** summary: the CLI's own summary of what came before, written when it compacted the conversation */
  role: "user" | "assistant" | "tool" | "summary";
  text: string;
  /** a file the tool wrote or edited */
  file?: string;
  /** a shell command the tool ran */
  cmd?: string;
}

export interface MemoryFile {
  label: string;
  path: string;
  text: string;
}

export interface Homes {
  claude?: string;
  codex?: string;
  home?: string;
}

const HEAD_BYTES = 256 * 1024;
const TAIL_BYTES = 512 * 1024;
const MEMORY_FILE_MAX = 6000;
const MEMORY_TOTAL_MAX = 30_000;
const LAST_TURNS_MAX = 14_000;

const claudeHome = (h: Homes) => h.claude ?? process.env.CLAUDE_CONFIG_DIR ?? path.join(h.home ?? os.homedir(), ".claude");
const codexHome = (h: Homes) => h.codex ?? process.env.CODEX_HOME ?? path.join(h.home ?? os.homedir(), ".codex");
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

function readPart(file: string, from: "head" | "tail", bytes: number): string {
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size;
    const start = from === "head" ? 0 : Math.max(0, size - bytes);
    const len = Math.min(bytes, size - start);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, start);
    let text = buf.toString("utf8");
    // drop the cut line at either end
    if (from === "tail" && start > 0) text = text.slice(text.indexOf("\n") + 1);
    if (from === "head" && len < size) text = text.slice(0, text.lastIndexOf("\n") + 1);
    return text;
  } finally {
    fs.closeSync(fd);
  }
}

function records(text: string): Record<string, any>[] {
  const out: Record<string, any>[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* a half-written line */
    }
  }
  return out;
}

/** What the CLI itself puts in the person's place: command echoes, reminders, "a background task ended". */
const isCliText = (t: string) => /^\s*(<(command-|local-command|system-reminder|task-notification|bash-|teammate-message|cross-session-message)|\[SYSTEM NOTIFICATION|Caveat:)/.test(t);

/** Text a person typed (not tool results, not the CLI's own injected context). */
function claudeUserText(r: Record<string, any>): string | null {
  // typed while the AI was busy: kept as a queue record, absorbed into the running turn
  if (r.type === "queue-operation" && r.operation === "enqueue" && typeof r.content === "string") return isCliText(r.content) ? null : r.content.trim() || null;
  if (r.type !== "user" || r.isSidechain || r.isMeta || r.isCompactSummary) return null;
  const c = r.message?.content;
  const text = typeof c === "string" ? c : Array.isArray(c) ? c.filter((x: any) => x?.type === "text").map((x: any) => x.text).join("\n") : "";
  if (!text.trim()) return null;
  if (isCliText(text)) return null;
  return text.trim();
}

const isInjected = (t: string) => /^\s*<(environment_context|user_instructions|permissions|turn_aborted|system)/.test(t) || /^# AGENTS\.md instructions/.test(t);

function codexUserText(r: Record<string, any>): string | null {
  if (r.type === "event_msg" && r.payload?.type === "user_message" && typeof r.payload.message === "string") return isInjected(r.payload.message) ? null : r.payload.message.trim() || null;
  return null;
}

function codexHasUserEvents(recs: Record<string, any>[]): boolean {
  return recs.some((r) => r.type === "event_msg" && r.payload?.type === "user_message");
}

function codexMessageText(r: Record<string, any>, role: "user" | "assistant"): string | null {
  if (r.type !== "response_item" || r.payload?.type !== "message" || r.payload.role !== role || !Array.isArray(r.payload.content)) return null;
  const t = r.payload.content
    .filter((c: any) => typeof c?.text === "string")
    .map((c: any) => c.text)
    .join("\n")
    .trim();
  if (!t || (role === "user" && isInjected(t))) return null;
  return t;
}

/** The folder of a Claude project directory name ("D--Projects-X" ← "D:\Projects\X"), as Claude Code names it. */
export function claudeProjectSlug(dir: string): string {
  return path.resolve(dir).replace(/[^A-Za-z0-9]/g, "-");
}

function summarizeClaude(file: string): ConvSummary | null {
  const st = fs.statSync(file);
  const head = records(readPart(file, "head", HEAD_BYTES));
  const tail = st.size > HEAD_BYTES ? records(readPart(file, "tail", TAIL_BYTES)) : head;
  const withCwd = head.find((r) => typeof r.cwd === "string" && r.sessionId);
  if (!withCwd) return null;
  const prompts = head.map(claudeUserText).filter((t): t is string => !!t);
  // Claude Code repeats the last request near the end of the file ("last-prompt"), however much work followed it.
  const asked = (r: Record<string, any>) => (r.type === "last-prompt" ? (typeof r.lastPrompt === "string" && !isCliText(r.lastPrompt) ? r.lastPrompt.trim() || null : null) : claudeUserText(r));
  let lastPrompts = tail.map(asked).filter((t): t is string => !!t);
  // a long stretch of tool output at the end: look further back for the last request
  if (!lastPrompts.length && st.size > TAIL_BYTES) lastPrompts = records(readPart(file, "tail", 6 * TAIL_BYTES)).map(asked).filter((t): t is string => !!t);
  const title = [...tail].reverse().find((r) => r.type === "ai-title" && typeof r.aiTitle === "string")?.aiTitle ?? [...tail].reverse().find((r) => r.type === "summary")?.summary ?? "";
  const firstTs = Date.parse(head.find((r) => r.timestamp)?.timestamp ?? "") || st.birthtimeMs;
  return {
    agent: "claude",
    id: String(withCwd.sessionId),
    file,
    cwd: String(withCwd.cwd),
    title: clip(oneLine(String(title || prompts[0] || "")), 120),
    firstPrompt: clip(oneLine(prompts[0] ?? ""), 200),
    lastPrompt: clip(oneLine(lastPrompts.at(-1) ?? prompts.at(-1) ?? ""), 200),
    startedAt: firstTs,
    updatedAt: st.mtimeMs,
    bytes: st.size,
    oneOff: head.some((r) => r.entrypoint === "sdk-cli"),
    model: [...tail].reverse().find((r) => r.type === "assistant" && typeof r.message?.model === "string" && r.message.model !== "<synthetic>")?.message.model ?? null,
    effort: [...tail].reverse().find((r) => typeof r.effort === "string")?.effort ?? null,
  };
}

function summarizeCodex(file: string): ConvSummary | null {
  const st = fs.statSync(file);
  const head = records(readPart(file, "head", HEAD_BYTES));
  const tail = st.size > HEAD_BYTES ? records(readPart(file, "tail", TAIL_BYTES)) : head;
  const meta = head.find((r) => r.type === "session_meta")?.payload;
  if (!meta?.id || !meta.cwd) return null;
  const pick = (recs: Record<string, any>[]) => (codexHasUserEvents(recs) ? recs.map(codexUserText) : recs.map((r) => codexMessageText(r, "user"))).filter((t): t is string => !!t);
  const prompts = pick(head);
  const lastPrompts = pick(tail);
  return {
    agent: "codex",
    id: String(meta.id),
    file,
    cwd: String(meta.cwd),
    title: clip(oneLine(prompts[0] ?? ""), 120),
    firstPrompt: clip(oneLine(prompts[0] ?? ""), 200),
    lastPrompt: clip(oneLine(lastPrompts.at(-1) ?? prompts.at(-1) ?? ""), 200),
    startedAt: Date.parse(meta.timestamp ?? "") || st.birthtimeMs,
    updatedAt: st.mtimeMs,
    bytes: st.size,
    oneOff: meta.originator === "codex_exec" || meta.source === "exec",
    ...codexDepth([...head, ...tail]),
  };
}

function codexDepth(recs: Record<string, any>[]): { model: string | null; effort: string | null } {
  const ctx = [...recs].reverse().find((r) => r.type === "turn_context")?.payload ?? {};
  const effort = ctx.effort ?? ctx.reasoning_effort ?? ctx.model_reasoning_effort ?? null;
  return { model: typeof ctx.model === "string" ? ctx.model : null, effort: typeof effort === "string" ? effort : null };
}

/**
 * Where the work stood: the last task list or plan the AI kept (Claude's TodoWrite/TaskCreate/TaskUpdate,
 * Codex's update_plan), and the reasons it gave for its choices. A new AI that only reads the last request
 * redoes the thinking shallowly; these are what it would otherwise lose.
 */
export function workState(conv: Pick<ConvSummary, "agent" | "file">): { plan: string[]; reasons: string[] } {
  const recs = records(fs.statSync(conv.file).size > 8 * 1024 * 1024 ? readPart(conv.file, "tail", 8 * 1024 * 1024) : fs.readFileSync(conv.file, "utf8"));
  let plan: string[] = [];
  const tasks = new Map<string, { subject: string; status: string }>();
  const mark = (s: string) => (s === "completed" ? "[x]" : s === "in_progress" ? "[~]" : "[ ]");
  const texts: string[] = [];
  for (const r of recs) {
    if (r.isSidechain) continue;
    const items: any[] = conv.agent === "claude" ? (r.type === "assistant" && Array.isArray(r.message?.content) ? r.message.content : []) : r.type === "response_item" ? [r.payload] : [];
    for (const c of items) {
      if (c?.type === "text" && typeof c.text === "string") texts.push(c.text);
      if (c?.type === "message" && c.role === "assistant" && Array.isArray(c.content)) texts.push(c.content.map((x: any) => x?.text ?? "").join("\n"));
      const name = String(c?.name ?? "");
      let input: any = c?.input ?? null;
      if (!input && typeof c?.arguments === "string") {
        try {
          input = JSON.parse(c.arguments);
        } catch {
          input = null;
        }
      }
      if (!input) continue;
      if (name === "TodoWrite" && Array.isArray(input.todos)) plan = input.todos.map((t: any) => `${mark(t.status)} ${clip(oneLine(String(t.content ?? t.activeForm ?? "")), 200)}`);
      else if (name === "update_plan" && Array.isArray(input.plan)) plan = input.plan.map((t: any) => `${mark(t.status)} ${clip(oneLine(String(t.step ?? "")), 200)}`);
      else if (name === "TaskCreate" && input.subject) tasks.set(String(tasks.size + 1), { subject: clip(oneLine(String(input.subject)), 200), status: "pending" });
      else if (name === "TaskUpdate" && input.taskId && tasks.has(String(input.taskId))) {
        const t = tasks.get(String(input.taskId))!;
        if (input.status) t.status = input.status === "deleted" ? "deleted" : String(input.status);
        if (input.subject) t.subject = clip(oneLine(String(input.subject)), 200);
      }
    }
  }
  if (tasks.size) plan = [...tasks.values()].filter((t) => t.status !== "deleted").map((t) => `${mark(t.status)} ${t.subject}`);
  // Sentences that carry a choice and its reason.
  const REASON = /(왜냐하면|때문|이유는|탓에|해서입니다|대신에?\s|으로 정했|로 정했|기로 했|결정했|선택했|하지 않기로|미루기로|보류|원인은|원인이|확인해 보니|because|instead of|decided|chose|so that|root cause|trade-?off|rather than)/i;
  const reasons: string[] = [];
  for (const t of texts.slice(-120)) {
    for (const s of t.split(/(?<=[.!?。])\s+|\n+/)) {
      const line = oneLine(s);
      // A bullet in a report to the person is a list of what was done, not a reason.
      if (line.length >= 20 && line.length <= 400 && !/^([-*+>]\s|\d+[.)]\s|[|#])/.test(line) && REASON.test(line) && !reasons.includes(line)) reasons.push(line);
    }
  }
  return { plan: plan.slice(0, 40), reasons: reasons.slice(-15) };
}

function newest(files: { file: string; mtime: number }[], n: number) {
  return files.sort((a, b) => b.mtime - a.mtime).slice(0, n);
}

const sameOrInside = (child: string, parent: string) => {
  const c = path.resolve(child).toLowerCase();
  const p = path.resolve(parent).toLowerCase();
  return c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep);
};

/**
 * Recent conversations on this PC, newest first. With `cwd`, only those that ran in that folder or under it, or in a
 * folder above it (a conversation started at the repository root that worked on this folder).
 */
export function listConversations(opts: { cwd?: string | null; limit?: number; scan?: number; oneOff?: boolean } & Homes = {}): ConvSummary[] {
  const limit = Math.min(opts.limit ?? 30, 200);
  const scan = opts.scan ?? 150;
  const found: { file: string; mtime: number; agent: ConvAgent }[] = [];
  const projects = path.join(claudeHome(opts), "projects");
  try {
    for (const dir of fs.readdirSync(projects)) {
      const d = path.join(projects, dir);
      let names: string[] = [];
      try {
        names = fs.readdirSync(d).filter((n) => n.endsWith(".jsonl"));
      } catch {
        continue;
      }
      for (const n of names) {
        try {
          found.push({ file: path.join(d, n), mtime: fs.statSync(path.join(d, n)).mtimeMs, agent: "claude" });
        } catch {
          /* gone */
        }
      }
    }
  } catch {
    /* no Claude Code here */
  }
  const sessions = path.join(codexHome(opts), "sessions");
  const walk = (dir: string, depth: number) => {
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      const f = path.join(dir, n);
      if (depth < 3) walk(f, depth + 1);
      else if (n.startsWith("rollout-") && n.endsWith(".jsonl")) {
        try {
          found.push({ file: f, mtime: fs.statSync(f).mtimeMs, agent: "codex" });
        } catch {
          /* gone */
        }
      }
    }
  };
  walk(sessions, 0);
  const out: ConvSummary[] = [];
  for (const f of newest(found, scan) as typeof found) {
    let s: ConvSummary | null = null;
    try {
      s = f.agent === "claude" ? summarizeClaude(f.file) : summarizeCodex(f.file);
    } catch {
      s = null;
    }
    if (!s || (!s.firstPrompt && !s.lastPrompt) || (s.oneOff && !opts.oneOff)) continue;
    if (opts.cwd && !(sameOrInside(s.cwd, opts.cwd) || sameOrInside(opts.cwd, s.cwd))) continue;
    out.push(s);
    if (out.length >= limit) break;
  }
  return out;
}

/** A conversation file by its agent and id (only files under the CLIs' own folders). */
export function findConversation(agent: ConvAgent, id: string, homes: Homes = {}): ConvSummary | null {
  if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) return null;
  if (agent === "claude") {
    const projects = path.join(claudeHome(homes), "projects");
    try {
      for (const dir of fs.readdirSync(projects)) {
        const f = path.join(projects, dir, `${id}.jsonl`);
        if (fs.existsSync(f)) return summarizeClaude(f);
      }
    } catch {
      return null;
    }
    return null;
  }
  return listConversations({ ...homes, limit: 200, scan: 2000, oneOff: true }).find((c) => c.agent === "codex" && c.id === id) ?? null;
}

const FILE_KEYS = ["file_path", "path", "notebook_path"];

/** The turns of a conversation: what people asked, what the AI said, and what its tools touched. */
export function readConversation(conv: Pick<ConvSummary, "agent" | "file">): ConvTurn[] {
  const recs = records(fs.statSync(conv.file).size > 8 * 1024 * 1024 ? readPart(conv.file, "tail", 8 * 1024 * 1024) : fs.readFileSync(conv.file, "utf8"));
  const out: ConvTurn[] = [];
  if (conv.agent === "claude") {
    for (const r of recs) {
      if (r.isSidechain) continue;
      if (r.type === "user" && r.isCompactSummary) {
        const c = r.message?.content;
        const text = typeof c === "string" ? c : Array.isArray(c) ? c.map((x: any) => x?.text ?? "").join("\n") : "";
        if (text.trim()) out.push({ role: "summary", text: text.trim() });
        continue;
      }
      const u = claudeUserText(r);
      if (u) {
        out.push({ role: "user", text: u });
        continue;
      }
      if (r.type !== "assistant" || !Array.isArray(r.message?.content)) continue;
      for (const c of r.message.content) {
        if (c?.type === "text" && c.text?.trim()) out.push({ role: "assistant", text: c.text.trim() });
        else if (c?.type === "tool_use") {
          const input = c.input ?? {};
          const file = FILE_KEYS.map((k) => input[k]).find((v) => typeof v === "string");
          const cmd = typeof input.command === "string" ? input.command : undefined;
          out.push({ role: "tool", text: String(c.name ?? "tool"), ...(file ? { file } : {}), ...(cmd ? { cmd } : {}) });
        }
      }
    }
    return out;
  }
  const userEvents = codexHasUserEvents(recs);
  for (const r of recs) {
    const u = userEvents ? codexUserText(r) : codexMessageText(r, "user");
    if (u) {
      out.push({ role: "user", text: u });
      continue;
    }
    const a = codexMessageText(r, "assistant");
    if (a) {
      out.push({ role: "assistant", text: a });
      continue;
    }
    const p = r.payload;
    if (r.type === "compacted" && typeof p?.message === "string" && p.message.trim()) {
      out.push({ role: "summary", text: p.message.trim() });
      continue;
    }
    if (r.type !== "response_item" || (p?.type !== "custom_tool_call" && p?.type !== "function_call")) continue;
    const name = String(p.name ?? "tool");
    let input = typeof p.input === "string" ? p.input : typeof p.arguments === "string" ? p.arguments : "";
    let cmd: string | undefined;
    try {
      const j = JSON.parse(input);
      if (Array.isArray(j.command)) cmd = j.command.join(" ");
      else if (typeof j.command === "string") cmd = j.command;
      else if (typeof j.cmd === "string") cmd = j.cmd;
      if (typeof j.input === "string") input = j.input;
    } catch {
      /* free-form input (apply_patch) */
    }
    const files = [...input.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm)].map((m) => m[1].trim());
    if (files.length) for (const file of files) out.push({ role: "tool", text: name, file });
    else out.push({ role: "tool", text: name, ...(cmd ? { cmd } : {}) });
  }
  return out;
}

function readCapped(file: string): string | null {
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return null;
    const text = fs.readFileSync(file, "utf8");
    return text.trim() ? clip(text.trim(), MEMORY_FILE_MAX) : null;
  } catch {
    return null;
  }
}

const GENERIC_DIRS = new Set(["src", "app", "apps", "code", "projects", "project", "portfolio", "work", "repos", "users", "user", "documents", "desktop", "packages", "runner", "web", "server", "client"]);

function mentionsFolder(name: string, text: string, words: string[]): boolean {
  if (!words.length) return false;
  const hay = [name, ...text.split("\n").slice(0, 8)].join("\n").toLowerCase();
  return words.some((w) => hay.includes(w));
}

/** The memory every kind of AI keeps for this folder: instruction files up the tree, Claude's project memory, DevHub's. */
export function memoryFiles(cwd: string, opts: Homes & { stopAt?: string | null } = {}): MemoryFile[] {
  const out: MemoryFile[] = [];
  const seen = new Set<string>();
  const add = (label: string, file: string) => {
    const key = path.resolve(file).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    const text = readCapped(file);
    if (text) out.push({ label, path: file, text });
  };
  // instruction files from the folder up (nearest first), at most 6 levels
  let dir = path.resolve(cwd);
  const dirs: string[] = [];
  for (let i = 0; i < 6; i++) {
    dirs.push(dir);
    const up = path.dirname(dir);
    if (up === dir || (opts.stopAt && path.resolve(dir).toLowerCase() === path.resolve(opts.stopAt).toLowerCase())) break;
    dir = up;
  }
  for (const d of dirs) {
    for (const name of ["CLAUDE.md", "AGENTS.md", "GEMINI.md", path.join(".claude", "CLAUDE.md")]) add(`${name} (${d})`, path.join(d, name));
  }
  add("내 Claude 지침 (~/.claude/CLAUDE.md)", path.join(claudeHome(opts), "CLAUDE.md"));
  add("내 Codex 지침 (~/.codex/AGENTS.md)", path.join(codexHome(opts), "AGENTS.md"));
  // Claude Code's own memory, kept per project folder: the folder and those above it
  // names that identify this work: the folder and the ones under the stop folder ("BaekDiscord", "runner")
  const words = dirs
    .slice(0, Math.max(1, dirs.length - 1))
    .map((d) => path.basename(d).toLowerCase())
    .filter((w) => w.length >= 4 && !GENERIC_DIRS.has(w));
  for (const d of dirs) {
    const memDir = path.join(claudeHome(opts), "projects", claudeProjectSlug(d), "memory");
    let names: string[] = [];
    try {
      names = fs.readdirSync(memDir).filter((n) => n.endsWith(".md"));
    } catch {
      continue;
    }
    // the index first, then the notes it points to: rules about the person and how to work always,
    // notes about one project or resource only when they name this folder (a parent folder's memory
    // holds every project under it)
    names.sort((a, b) => (a === "MEMORY.md" ? -1 : b === "MEMORY.md" ? 1 : a.localeCompare(b)));
    const own = d.toLowerCase() === path.resolve(cwd).toLowerCase();
    for (const n of names) {
      const f = path.join(memDir, n);
      if (!own && n !== "MEMORY.md" && !/^(user|feedback)_/i.test(n) && !mentionsFolder(n, readCapped(f) ?? "", words)) continue;
      add(`Claude 기억 ${n} (${d})`, f);
    }
  }
  return out;
}

/** DevHub's own: confirmed team memory and the open handoff records of the project. */
export function devhubMemory(cwd: string, stopAt: string): string {
  const root = findHandoffRoot(cwd, stopAt);
  const parts: string[] = [];
  try {
    const mem = memoryContext(readMemory(root ?? cwd));
    if (mem) parts.push(mem);
  } catch {
    /* none */
  }
  if (root) {
    try {
      const block = contextBlock(resolveOpen(listHandoffs(root)).slice(0, 5));
      if (block) parts.push(block);
    } catch {
      /* none */
    }
  }
  return parts.join("\n\n");
}

export function gitState(cwd: string): string {
  const run = (args: string[]) => {
    try {
      return execFileSync("git", args, { cwd, windowsHide: true, timeout: 15_000, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
      return "";
    }
  };
  const branch = run(["rev-parse", "--abbrev-ref", "HEAD"]);
  if (!branch) return "";
  const status = run(["status", "--short", "--", "."]).split("\n").slice(0, 60).join("\n");
  const log = run(["log", "--oneline", "-5"]);
  return [`브랜치: ${branch}`, log ? `최근 커밋:\n${log}` : "", status ? `커밋 안 된 변경(이 폴더):\n${status}` : "커밋 안 된 변경 없음(이 폴더)"].filter(Boolean).join("\n\n");
}

const AGENT_NAME: Record<ConvAgent, string> = { claude: "Claude Code", codex: "Codex" };

/** The document the next AI reads first. */
export function buildTakeoverBrief(input: { conv: ConvSummary; turns: ConvTurn[]; memories: MemoryFile[]; devhub: string; git: string; target: string; note?: string | null; state?: { plan: string[]; reasons: string[] } | null; depth?: string | null }): string {
  const { conv, turns } = input;
  const prompts = turns.filter((t) => t.role === "user").map((t) => clip(oneLine(t.text), 300));
  const files = [...new Set(turns.filter((t) => t.file).map((t) => t.file as string))];
  const cmds = turns.filter((t) => t.cmd).map((t) => clip(oneLine(t.cmd as string), 160));
  // the last turns word for word, newest kept when it runs long
  const last: string[] = [];
  let size = 0;
  for (let i = turns.length - 1; i >= 0 && last.length < 24; i--) {
    const t = turns[i];
    if (t.role === "tool" || t.role === "summary") continue;
    const block = `**${t.role === "user" ? "사람" : AGENT_NAME[conv.agent]}:** ${clip(t.text, 3000)}`;
    if (size + block.length > LAST_TURNS_MAX && last.length) break;
    last.unshift(block);
    size += block.length;
  }
  const summary = [...turns].reverse().find((t) => t.role === "summary")?.text ?? "";
  let memSize = 0;
  const mem: string[] = [];
  for (const m of input.memories) {
    if (memSize + m.text.length > MEMORY_TOTAL_MAX) {
      mem.push(`- (생략) ${m.label}: ${m.path}`);
      continue;
    }
    mem.push(`### ${m.label}\n\n${m.text}`);
    memSize += m.text.length;
  }
  const doc = [
    `# 이어받기: ${conv.title || conv.firstPrompt || conv.id}`,
    "",
    `${AGENT_NAME[conv.agent]}가 하던 대화(${conv.id})를 ${input.target}가 이어받습니다. 폴더: ${conv.cwd}. 마지막 활동: ${new Date(conv.updatedAt).toLocaleString("ko-KR")}. 원래 대화 파일: ${conv.file}`,
    input.note ? `\n사람이 덧붙인 말: ${input.note}` : "",
    "",
    "## 이어서 할 일",
    "",
    "앞선 AI가 맡았던 일 전체(처음 요청과 이후 요청)를 끝내는 것이 목표입니다. 사람이 앞선 AI에게 '여기서 멈춰', '일단 거기까지'처럼 그 AI의 차례를 끝내라고 한 말은 이어받는 당신에게 한 말이 아니니 남은 일을 이어서 하세요. 다만 '이 파일은 건드리지 마'처럼 범위를 정한 말과 사람이 덧붙인 말은 그대로 지키세요. 먼저 '바꾼 파일'과 '지금 저장소 상태'를 확인해 이미 끝난 일은 다시 하지 말고, 기억에 적힌 규칙과 사용자 취향을 그대로 따르세요. 판단이 갈리는 것은 사람에게 물으세요.",
    "",
    ...(conv.model || conv.effort || input.depth
      ? [
          "## 앞선 AI의 사고 수준",
          "",
          `${AGENT_NAME[conv.agent]}가 ${conv.model ?? "알 수 없는 모델"}${conv.effort ? `, 생각 깊이 ${conv.effort}` : ""}로 하던 일입니다.${input.depth ? ` 이어받는 쪽도 ${input.depth}로 시작합니다.` : ""}`,
          "같은 깊이로 이어가세요: 결론만 따라 하지 말고 아래 '계획'과 '판단과 이유'를 먼저 읽어 왜 그렇게 정했는지 확인하고, 그 이유가 지금 코드와 맞는지 직접 확인한 뒤 진행하세요. 이유가 틀렸으면 고치기 전에 사람에게 알리세요.",
          "",
        ]
      : []),
    ...(input.state?.plan.length ? ["## 앞선 AI가 따르던 계획 ([x] 끝, [~] 하던 중, [ ] 남음)", "", ...input.state.plan.map((p) => `- ${p}`), ""] : []),
    ...(input.state?.reasons.length ? ["## 판단과 이유 (앞선 AI가 쓴 문장 그대로)", "", ...input.state.reasons.map((r) => `- ${r}`), ""] : []),
    `## 지금까지 사람이 요청한 것 (${prompts.length}개 중 최근 ${Math.min(prompts.length, 20)}개)`,
    "",
    ...prompts.slice(-20).map((p, i) => `${i + 1}. ${p}`),
    "",
    `## 바꾼 파일 (${files.length}개)`,
    "",
    ...(files.length ? files.slice(-60).map((f) => `- ${f}`) : ["- (없음)"]),
    "",
    `## 실행한 명령 (최근 ${Math.min(cmds.length, 20)}개)`,
    "",
    ...(cmds.length ? cmds.slice(-20).map((c) => `- \`${c.replace(/`/g, "'")}\``) : ["- (없음)"]),
    "",
    ...(summary ? ["## 앞선 대화 요약 (CLI가 대화를 줄이며 쓴 것)", "", clip(summary, 16_000), ""] : []),
    "## 마지막 대화 (그대로)",
    "",
    ...last.flatMap((b) => [b, ""]),
    "## 기억",
    "",
    ...(mem.length ? mem.flatMap((m) => [m, ""]) : ["(이 폴더에 남은 기억 파일이 없습니다)", ""]),
    ...(input.devhub ? ["## DevHub 팀 기억과 인계 기록", "", input.devhub, ""] : []),
    "## 지금 저장소 상태",
    "",
    input.git || "(git 저장소가 아닙니다)",
    "",
  ].join("\n");
  return redactSecrets(doc);
}

export function takeoverName(conv: ConvSummary, now = Date.now()): string {
  const d = new Date(now);
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}-${String(d.getHours()).padStart(2, "0")}${String(d.getMinutes()).padStart(2, "0")}`;
  return `${stamp}-${conv.agent}-${conv.id.slice(0, 8)}.md`;
}

/** Write the brief into the project (ignored by git: it holds conversation text). */
export function writeTakeover(folder: string, name: string, brief: string): string {
  const dir = path.join(folder, ".devhub", "takeover");
  fs.mkdirSync(dir, { recursive: true });
  const ignore = path.join(dir, ".gitignore");
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, "# 이어받기 문서는 대화 내용을 담아 커밋하지 않습니다\n*\n");
  const file = path.join(dir, name);
  fs.writeFileSync(file, brief);
  return file;
}

export interface TakeoverPlan {
  conv: ConvSummary;
  file: string;
  /** what to start: the same AI's own resume, or a new session handed the brief */
  preset: string;
  resume: string | null;
  initialMessage: string | null;
  prompt: string | null;
  cwd: string;
  /** Set when the depth is kept: passed to the new session as `--model`/`--effort`. */
  model?: string | null;
  effort?: string | null;
  depth?: Depth | null;
}

/** The model and effort that keep the depth the work was done at, on the AI taking it over. */
export function matchDepth(conv: Pick<ConvSummary, "model" | "effort">, targetAgent: ConvAgent): { depth: Depth; model: string | null; effort: string; label: string } | null {
  const d = depthOfModel(conv.model, conv.effort);
  if (!d) return null;
  const model = targetAgent === "claude" ? CLAUDE_MODEL[d] : null;
  // The same AI keeps its own effort word when it had one.
  const effort = conv.effort && /^(low|medium|high|xhigh|max)$/.test(conv.effort) ? conv.effort : EFFORT[d];
  return { depth: d, model, effort, label: `${model ? `${model}, ` : ""}생각 깊이 ${effort}` };
}

export const TAKEOVER_TARGETS = ["claude", "codex", "claude-print", "codex-exec"] as const;
export type TakeoverTarget = (typeof TAKEOVER_TARGETS)[number];

/**
 * Prepare a takeover: write the brief, and say how to start. `native` (default on) lets the same kind of
 * AI resume its own conversation instead of reading the brief; the brief is written either way.
 */
export function planTakeover(conv: ConvSummary, target: TakeoverTarget, opts: Homes & { stopAt: string; folder?: string | null; native?: boolean; note?: string | null; now?: number; keepDepth?: boolean }): TakeoverPlan {
  const folder = opts.folder && fs.existsSync(opts.folder) ? opts.folder : fs.existsSync(conv.cwd) ? conv.cwd : null;
  if (!folder) throw new Error(`원래 폴더가 없습니다: ${conv.cwd}`);
  const targetAgent: ConvAgent = target.startsWith("codex") ? "codex" : "claude";
  const interactive = target === "claude" || target === "codex";
  const keep = opts.keepDepth === false ? null : matchDepth(conv, targetAgent);
  let state: { plan: string[]; reasons: string[] } | null = null;
  try {
    state = workState(conv);
  } catch {
    /* an unreadable transcript still leaves the rest of the brief */
  }
  const brief = buildTakeoverBrief({
    state,
    depth: keep?.label ?? null,
    conv,
    turns: readConversation(conv),
    memories: memoryFiles(folder, { ...opts, stopAt: opts.stopAt }),
    devhub: devhubMemory(folder, opts.stopAt),
    git: gitState(folder),
    target: interactive ? AGENT_NAME[targetAgent] : `${AGENT_NAME[targetAgent]}(한 번 실행)`,
    note: opts.note,
  });
  const file = writeTakeover(folder, takeoverName(conv, opts.now), brief);
  const rel = path.relative(folder, file).replace(/\\/g, "/");
  // the same AI, interactive, in the folder it ran in: its own conversation goes on
  const sameFolder = path.resolve(folder).toLowerCase() === path.resolve(conv.cwd).toLowerCase();
  const depth = keep ? { model: keep.model, effort: keep.effort, depth: keep.depth } : {};
  if (opts.native !== false && interactive && targetAgent === conv.agent && sameFolder) {
    // Its own conversation goes on with the same model; only the effort is kept. It remembers: pointing it at the brief only made it read that instead.
    return { conv, file, preset: target, resume: conv.id, initialMessage: opts.note || null, prompt: null, cwd: folder, ...(keep ? { effort: keep.effort, depth: keep.depth } : {}) };
  }
  const message = `다른 AI(${AGENT_NAME[conv.agent]})가 하던 일을 이어받습니다. 먼저 ${rel} 파일을 끝까지 읽고, 거기 적힌 마지막 요청을 이어서 하세요.${opts.note ? ` 덧붙임: ${opts.note}` : ""}`;
  return interactive
    ? { conv, file, preset: target, resume: null, initialMessage: message, prompt: null, cwd: folder, ...depth }
    : { conv, file, preset: target, resume: null, initialMessage: null, prompt: `${message}\n\n${brief}`, cwd: folder, ...depth };
}

/**
 * A conversation's history for reading (the "내역" view): every turn, secrets masked, long texts cut,
 * at most `max` turns (the newest kept).
 */
export function conversationTurns(conv: Pick<ConvSummary, "agent" | "file">, max = 600): ConvTurn[] {
  const turns = readConversation(conv);
  return turns.slice(-max).map((t) => ({
    ...t,
    text: redactSecrets(t.role === "tool" ? t.text : clip(t.text, t.role === "summary" ? 20_000 : 8_000)),
    ...(t.cmd ? { cmd: redactSecrets(clip(t.cmd, 500)) } : {}),
  }));
}
