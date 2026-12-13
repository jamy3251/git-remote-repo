import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { HandoffProject, InboxItem, IssueItem, TaskTemplate, WorkLogEntry } from "./protocol.js";
import { RunnerError } from "./errors.js";
import { redactSecrets } from "./security.js";

const run = promisify(execFile);

/* ---------- Shared task templates: `.devhub/templates/<id>.md` ---------- */

export const TEMPLATE_DIR = path.join(".devhub", "templates");

/** The nearest folder at or above `cwd` (not above `stopAt`) that has `.devhub/templates`. */
export function findTemplateRoot(cwd: string, stopAt: string): string | null {
  let dir = path.resolve(cwd);
  const stop = path.resolve(stopAt);
  for (;;) {
    try {
      if (fs.statSync(path.join(dir, TEMPLATE_DIR)).isDirectory()) return dir;
    } catch {
      /* not here */
    }
    const up = path.dirname(dir);
    if (dir === stop || up === dir) return null;
    dir = up;
  }
}

export function parseTemplate(id: string, raw: string): TaskTemplate {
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
  const prompt = body.trim();
  const goal = meta.goal || null;
  const vars = templateVars(`${prompt}\n${goal ?? ""}`);
  return { id, title: meta.title || id, prompt, goal, preset: meta.preset || null, ...(vars.length ? { vars } : {}) };
}

/** Blanks filled in when a template is used: `{{이름}}` or `{{이름|기본값}}`. These fill themselves. */
export const BUILTIN_VARS = ["오늘", "폴더"];
const VAR_RE = /\{\{\s*([\p{L}\p{N}_ -]{1,30}?)\s*(?:\|([^}]{0,200}))?\}\}/gu;

export function templateVars(text: string): Array<{ name: string; default: string | null }> {
  const out = new Map<string, string | null>();
  for (const m of text.matchAll(VAR_RE)) {
    const name = m[1].trim();
    if (BUILTIN_VARS.includes(name)) continue;
    if (!out.has(name) || (out.get(name) === null && m[2] !== undefined)) out.set(name, m[2]?.trim() ?? null);
    if (out.size >= 12) break;
  }
  return [...out.entries()].map(([name, d]) => ({ name, default: d }));
}

/** Put values (and the built-ins) into the blanks; a blank with no value keeps its default, else stays as written. */
export function fillTemplate(text: string, values: Record<string, string>, ctx: { folder?: string; now?: number } = {}): string {
  const builtin: Record<string, string> = { 오늘: new Date(ctx.now ?? Date.now()).toISOString().slice(0, 10), 폴더: ctx.folder ? path.basename(ctx.folder) : "" };
  return text.replace(VAR_RE, (all, raw: string, d: string | undefined) => {
    const name = raw.trim();
    const v = values[name]?.trim() || builtin[name] || d?.trim();
    return v ? v : all;
  });
}

export function renderTemplate(t: Omit<TaskTemplate, "id">): string {
  const one = (s: string) => s.replace(/\s*\n\s*/g, " ").trim();
  const head = ["---", `title: ${one(t.title)}`, ...(t.goal ? [`goal: ${one(t.goal)}`] : []), ...(t.preset ? [`preset: ${one(t.preset)}`] : []), "---", ""];
  return [...head, t.prompt.trim(), ""].join("\n");
}

export function listTemplates(root: string): TaskTemplate[] {
  const dir = path.join(root, TEMPLATE_DIR);
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((f) => f.endsWith(".md") && f.toLowerCase() !== "readme.md");
  } catch {
    return [];
  }
  const out: TaskTemplate[] = [];
  for (const f of names) {
    try {
      out.push(parseTemplate(f.slice(0, -3), fs.readFileSync(path.join(dir, f), "utf8")));
    } catch {
      /* skip */
    }
  }
  return out.sort((a, b) => a.title.localeCompare(b.title, "ko") || a.id.localeCompare(b.id));
}

function slug(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9가-힣]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "template"
  );
}

/** Save an instruction as a template in `root` (a project folder). A new title never overwrites another. */
export function saveTemplate(root: string, input: { title?: unknown; prompt?: unknown; goal?: unknown; preset?: unknown }): TaskTemplate {
  const title = typeof input.title === "string" ? input.title.trim().slice(0, 80) : "";
  const prompt = typeof input.prompt === "string" ? input.prompt.trim().slice(0, 8000) : "";
  if (!title || !prompt) throw new RunnerError("bad_request", "제목과 지시가 필요합니다");
  const goal = typeof input.goal === "string" && input.goal.trim() ? input.goal.trim().slice(0, 300) : null;
  const preset = typeof input.preset === "string" && /^[a-z0-9-]{1,40}$/.test(input.preset) ? input.preset : null;
  const dir = path.join(root, TEMPLATE_DIR);
  fs.mkdirSync(dir, { recursive: true });
  let id = slug(title);
  for (let n = 2; fs.existsSync(path.join(dir, `${id}.md`)); n++) id = `${slug(title)}-${n}`;
  const t = { title, prompt: redactSecrets(prompt), goal, preset };
  fs.writeFileSync(path.join(dir, `${id}.md`), renderTemplate(t), "utf8");
  return { id, ...t };
}

/* ---------- GitHub issues as work ---------- */

export function parseIssues(json: string): IssueItem[] {
  const raw = JSON.parse(json) as Array<Record<string, unknown>>;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((i) => typeof i.number === "number" && typeof i.title === "string")
    .map((i) => ({
      number: i.number as number,
      title: (i.title as string).slice(0, 200),
      body: typeof i.body === "string" ? redactSecrets(i.body).slice(0, 4000) : "",
      url: typeof i.url === "string" ? i.url : "",
      labels: Array.isArray(i.labels) ? i.labels.map((l) => (l && typeof l === "object" && typeof (l as { name?: unknown }).name === "string" ? (l as { name: string }).name : "")).filter(Boolean) : [],
    }));
}

/** Open issues of the repository `cwd` is in, newest first, through the gh CLI the user is logged in to. */
export async function listIssues(cwd: string, limit = 30): Promise<IssueItem[]> {
  try {
    const { stdout } = await run("gh", ["issue", "list", "--state", "open", "--limit", String(limit), "--json", "number,title,body,url,labels"], { cwd, windowsHide: true, timeout: 20_000, maxBuffer: 8 * 1024 * 1024, encoding: "utf8" });
    return parseIssues(stdout);
  } catch (e) {
    const err = e as { code?: string; stderr?: string; message?: string };
    if (err.code === "ENOENT") throw new RunnerError("cli_missing", "gh CLI가 없습니다. GitHub CLI를 설치하고 gh auth login을 하세요");
    const msg = (err.stderr || err.message || "").trim().split(/\r?\n/)[0].slice(0, 200);
    throw new RunnerError("bad_request", `이슈를 읽지 못했습니다: ${msg || "gh 실행 실패"}`);
  }
}

/** An instruction that works on one issue and says so at the end. */
export function issuePrompt(issue: IssueItem): string {
  return [`GitHub 이슈 #${issue.number}를 처리한다: ${issue.title}`, issue.url ? `주소: ${issue.url}` : "", "", "이슈 내용:", issue.body.trim() || "(본문 없음)", "", "마지막에 이슈를 닫기에 충분한지, 남은 것이 무엇인지 보고한다. 이슈에 댓글을 달거나 닫지는 않는다."]
    .filter((l, i) => l !== "" || i > 1)
    .join("\n");
}

/* ---------- Team briefing: yesterday's handoff records, once a day ---------- */

const hhmm = /^([01]?\d|2[0-3]):([0-5]\d)$/;

export function parseBriefingAt(v: string | undefined | null): string | null {
  if (!v) return null;
  const m = hhmm.exec(v.trim());
  return m ? `${m[1].padStart(2, "0")}:${m[2]}` : null;
}

/** The next local time `at` ("09:00") after `now`. */
export function nextBriefingAt(at: string, now = Date.now()): number {
  const [h, m] = at.split(":").map(Number);
  const d = new Date(now);
  d.setHours(h, m, 0, 0);
  if (d.getTime() <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}

/**
 * What the team left in the last `sinceMs`: per project, who wrote records, their titles and what
 * is still open. Null when nobody wrote anything (nothing is sent).
 */
export function briefingText(projects: HandoffProject[], now = Date.now(), sinceMs = 24 * 60 * 60_000): string | null {
  const since = now - sinceMs;
  const blocks: string[] = [];
  for (const p of projects) {
    const recent = p.entries.filter((h) => h.at >= since);
    if (!recent.length) continue;
    const authors = [...new Set(recent.map((h) => h.author))];
    const lines = [`${path.basename(p.root)} · 기록 ${recent.length}건 (${authors.join(", ")})`];
    for (const h of recent.slice(0, 6)) lines.push(`- ${h.author}: ${h.title}`);
    if (recent.length > 6) lines.push(`- 외 ${recent.length - 6}건`);
    const open = [...new Set(p.entries.filter((h) => h.at >= since).flatMap((h) => h.next))];
    if (open.length) {
      lines.push("남은 일:");
      for (const n of open.slice(0, 5)) lines.push(`- ${n.slice(0, 120)}`);
      if (open.length > 5) lines.push(`- 외 ${open.length - 5}개`);
    }
    blocks.push(lines.join("\n"));
  }
  if (!blocks.length) return null;
  const day = new Date(now).toLocaleDateString("ko-KR", { month: "numeric", day: "numeric", weekday: "short" });
  return [`[DevHub] 팀 브리핑 ${day}`, ...blocks].join("\n\n");
}

/* ---------- The personal part of the morning briefing ---------- */

export interface PersonalInput {
  /** Names that count as this person (git user.name of the folders, aliases). */
  me: string[];
  worklog: Array<Pick<WorkLogEntry, "name" | "cwd" | "endedAt" | "status" | "exitCode" | "git" | "usage" | "author" | "stopReason">>;
  inbox: Array<Pick<InboxItem, "project" | "lane" | "reviewers"> & { report: Pick<InboxItem["report"], "title" | "author"> }>;
  waiting: Array<{ title: string; kind: string }>;
  handoffs: Array<{ title: string; author: string; at: number; to?: string[]; project: string }>;
  /** Products on this PC with what needs a look (products.ts flagsOf). */
  products?: Array<{ name: string; flags: Array<{ kind: string; text: string }> }>;
}

/**
 * What one person needs first in the morning: what waits on them (reviews they were named for,
 * checkpoints, work handed to them), how their own changes stand, and what their sessions did since yesterday.
 */
export function personalBriefing(i: PersonalInput, now = Date.now(), sinceMs = 24 * 60 * 60_000): string | null {
  const since = now - sinceMs;
  const me = (who: string | null | undefined) => !!who && i.me.some((m) => m.toLowerCase() === who.toLowerCase());
  const L: string[] = [];
  const toReview = i.inbox.filter((x) => !me(x.report.author) && (x.reviewers ?? []).some(me));
  const others = i.inbox.filter((x) => !me(x.report.author) && !(x.reviewers ?? []).some(me));
  const mine = i.inbox.filter((x) => me(x.report.author));
  const handed = i.handoffs.filter((h) => h.at >= now - 7 * sinceMs && (h.to ?? []).some(me));
  if (toReview.length || i.waiting.length || handed.length) {
    L.push("나를 기다리는 것");
    for (const x of toReview.slice(0, 5)) L.push(`- 검토 부탁: ${x.report.title} (${x.project}, ${x.report.author})`);
    if (others.length) L.push(`- 그 밖의 결재함 ${others.length}건`);
    for (const c of i.waiting.slice(0, 4)) L.push(`- 확인 대기: ${c.title}`);
    for (const h of handed.slice(0, 3)) L.push(`- 넘겨받은 일: ${h.title} (${h.project}, ${h.author})`);
  } else if (others.length) {
    L.push(`결재함 ${others.length}건`);
  }
  if (mine.length) {
    const fix = mine.filter((x) => x.lane === "fix").length;
    const ready = mine.filter((x) => x.lane === "commit").length;
    const wait = mine.length - fix - ready;
    L.push(`내 변경 ${mine.length}건: ${[ready ? `커밋만 남음 ${ready}` : "", fix ? `고칠 것 ${fix}` : "", wait ? `검토 대기 ${wait}` : ""].filter(Boolean).join(", ")}`);
  }
  const ran = i.worklog.filter((w) => w.endedAt >= since && (!w.author || me(w.author)));
  if (ran.length) {
    const bad = ran.filter((w) => !!w.stopReason || (w.exitCode !== null && w.exitCode !== 0));
    const cost = ran.reduce((n, w) => n + (w.usage?.costUsd ?? 0), 0);
    const lines = ran.reduce((n, w) => n + (w.git ? w.git.insertions + w.git.deletions : 0), 0);
    L.push(`어제부터 내 세션 ${ran.length}개${bad.length ? ` (멈춤·실패 ${bad.length})` : ""} · 바뀐 줄 ${lines}${cost ? ` · 추정 $${cost.toFixed(2)}` : ""}`);
    for (const w of bad.slice(0, 3)) L.push(`- 다시 볼 것: ${w.name} (${path.basename(w.cwd)}${w.stopReason ? `, ${w.stopReason}` : ""})`);
  }
  // Products: a site that does not answer or a failed last run is named; old uncommitted or unpushed work is counted.
  const products = i.products ?? [];
  const urgent = products.flatMap((p) => p.flags.filter((f) => f.kind === "down" || f.kind === "failed" || f.kind === "review").map((f) => `${p.name}: ${f.text}`));
  const unpushed = products.filter((p) => p.flags.some((f) => f.kind === "unpushed")).map((p) => p.name);
  const dirty = products.filter((p) => p.flags.some((f) => f.kind === "dirty")).map((p) => p.name);
  if (urgent.length || unpushed.length || dirty.length) {
    L.push("제품 살필 것");
    for (const u of urgent.slice(0, 5)) L.push(`- ${u}`);
    if (urgent.length > 5) L.push(`- 외 ${urgent.length - 5}건`);
    const names = (xs: string[]) => `${xs.slice(0, 4).join(", ")}${xs.length > 4 ? ` 외 ${xs.length - 4}` : ""}`;
    if (unpushed.length) L.push(`- 푸시 안 한 커밋: ${names(unpushed)}`);
    if (dirty.length) L.push(`- 사흘 넘게 미커밋: ${names(dirty)}`);
  }
  return L.length ? L.join("\n") : null;
}
