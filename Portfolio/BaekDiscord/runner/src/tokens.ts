import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import type { UsageBucket, UsageLimits, UsageReport } from "./protocol.js";
import { codexRolloutUsage, priceOf } from "./usage.js";

/**
 * 토큰·사용량 관리: every Claude Code and Codex conversation on this PC, not only the ones DevHub
 * started, counted per hour, project and model.
 *
 * Transcripts only grow, so each file is read once from where the last read stopped (offset kept in
 * `<dataDir>/token-ledger.json`). A plan's real limits are not published per token; DevHub measures
 * use as API list-price equivalent and turns the plan's own percentage (what the Claude app shows) into
 * a limit with one calibration: limit = used / percent.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const KEEP_DAYS = 40;
const WINDOW_MS = 5 * HOUR;

type Key = string; // `${hour}|${cwd}|${model}|${source}`
interface FileState {
  size: number;
  offset: number;
  source: "claude" | "codex";
  cwd: string;
  lastAt: number;
  model: string;
  /** Contributions of this file, so a rewritten file can be taken back out. */
  hours: Record<Key, UsageBucket>;
  skills: Record<string, { uses: number; lastAt: number }>;
  recentIds: string[];
}
interface Ledger {
  files: Record<string, FileState>;
  limits: UsageLimits;
  alerts: Record<string, number>;
}

export const DEFAULT_LIMITS: UsageLimits = { windowUsd: null, weekUsd: null, weekResetDay: null, weekResetHour: 0, projectMonthUsd: {}, freezeAtLimit: false, saver: false };

export const emptyBucket = (): UsageBucket => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, messages: 0 });
export function addBucket(a: UsageBucket, b: UsageBucket): UsageBucket {
  a.inputTokens += b.inputTokens;
  a.outputTokens += b.outputTokens;
  a.cacheReadTokens += b.cacheReadTokens;
  a.cacheWriteTokens += b.cacheWriteTokens;
  a.costUsd += b.costUsd;
  a.messages += b.messages;
  return a;
}
const round = (b: UsageBucket): UsageBucket => ({ ...b, costUsd: Math.round(b.costUsd * 10000) / 10000 });
export const tokensOf = (b: UsageBucket) => b.inputTokens + b.outputTokens + b.cacheReadTokens + b.cacheWriteTokens;
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

/** One assistant message line of a Claude transcript → its usage, or null. Same arithmetic as usage.ts. */
export function parseClaudeLine(line: string): { id: string | null; at: number; cwd: string | null; model: string; bucket: UsageBucket; skills: string[] } | null {
  if (!line.includes('"usage"') || !line.includes('"assistant"')) return null;
  let rec: { type?: string; timestamp?: string; cwd?: string; message?: { id?: string; model?: string; usage?: Record<string, unknown> & { cache_creation?: Record<string, unknown>; speed?: string } } };
  try {
    rec = JSON.parse(line);
  } catch {
    return null;
  }
  const m = rec.message;
  if (rec.type !== "assistant" || !m?.usage || !m.model || m.model === "<synthetic>") return null;
  const u = m.usage;
  const input = num(u.input_tokens);
  const output = num(u.output_tokens);
  const read = num(u.cache_read_input_tokens);
  const write = num(u.cache_creation_input_tokens);
  const write1h = Math.min(write, num(u.cache_creation?.ephemeral_1h_input_tokens));
  const p = priceOf(m.model, input + read + write);
  const rate = u.speed === "fast" ? 2 : 1;
  const cost = p ? (rate * (input * p.input + output * p.output + read * p.cacheRead + (write - write1h) * p.input * 1.25 + write1h * p.input * 2)) / 1_000_000 : 0;
  const skills: string[] = [];
  for (const s of line.matchAll(/"name":"Skill","input":\{"skill":"([^"\\]{1,80})"/g)) skills.push(s[1]);
  const at = rec.timestamp ? Date.parse(rec.timestamp) : NaN;
  return { id: m.id ?? null, at: Number.isFinite(at) ? at : 0, cwd: rec.cwd ?? null, model: m.model, bucket: { inputTokens: input, outputTokens: output, cacheReadTokens: read, cacheWriteTokens: write, costUsd: cost, messages: 1 }, skills };
}

/** Start of the current week given a reset weekday/hour (local), or a rolling 7 days. */
export function weekStart(now: number, resetDay: number | null, resetHour: number): { since: number; resetsAt: number | null } {
  if (resetDay === null) return { since: now - 7 * DAY, resetsAt: null };
  const d = new Date(now);
  d.setHours(resetHour, 0, 0, 0);
  const back = (d.getDay() - resetDay + 7) % 7;
  d.setDate(d.getDate() - back);
  if (d.getTime() > now) d.setDate(d.getDate() - 7);
  return { since: d.getTime(), resetsAt: d.getTime() + 7 * DAY };
}

export interface LedgerOptions {
  file: string;
  claudeHome?: string;
  codexHome?: string;
  /** Folder → project root (repository top) for grouping. */
  rootOf?: (cwd: string) => string | null;
  /** The runner's own API judgment calls since it started (not in any transcript). */
  runnerUsage?: () => { inputTokens: number; outputTokens: number; calls: number; brain: string };
}

export class TokenLedger {
  private l: Ledger;
  scanning = false;
  private lastScan = 0;

  constructor(private o: LedgerOptions) {
    let l: Ledger = { files: {}, limits: { ...DEFAULT_LIMITS }, alerts: {} };
    try {
      const raw = JSON.parse(fs.readFileSync(o.file, "utf8")) as Partial<Ledger>;
      l = { files: raw.files ?? {}, limits: { ...DEFAULT_LIMITS, ...(raw.limits ?? {}) }, alerts: raw.alerts ?? {} };
    } catch {
      /* first run */
    }
    this.l = l;
  }

  limits(): UsageLimits {
    return { ...this.l.limits, projectMonthUsd: { ...this.l.limits.projectMonthUsd } };
  }

  setLimits(p: Partial<UsageLimits>): UsageLimits {
    const pos = (v: unknown) => (v === null ? null : typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : undefined);
    const next = { ...this.l.limits };
    if ("windowUsd" in p) next.windowUsd = pos(p.windowUsd) ?? null;
    if ("weekUsd" in p) next.weekUsd = pos(p.weekUsd) ?? null;
    if ("weekResetDay" in p) next.weekResetDay = typeof p.weekResetDay === "number" && p.weekResetDay >= 0 && p.weekResetDay <= 6 ? Math.floor(p.weekResetDay) : null;
    if (typeof p.weekResetHour === "number" && p.weekResetHour >= 0 && p.weekResetHour <= 23) next.weekResetHour = Math.floor(p.weekResetHour);
    if (typeof p.freezeAtLimit === "boolean") next.freezeAtLimit = p.freezeAtLimit;
    if (typeof p.saver === "boolean") next.saver = p.saver;
    if (p.projectMonthUsd && typeof p.projectMonthUsd === "object") {
      const m: Record<string, number> = {};
      for (const [k, v] of Object.entries(p.projectMonthUsd)) if (typeof v === "number" && v > 0) m[k] = Math.round(v * 100) / 100;
      next.projectMonthUsd = m;
    }
    this.l.limits = next;
    this.save();
    return this.limits();
  }

  /** The plan shows "N% used": the limit is what was used divided by that share. */
  calibrate(p: { windowPercent?: number | null; weekPercent?: number | null }, now = Date.now()): UsageLimits {
    const r = this.report(now);
    const ok = (x: unknown): x is number => typeof x === "number" && x > 0 && x <= 100;
    if (ok(p.weekPercent) && r.week.costUsd > 0) this.l.limits.weekUsd = Math.round((r.week.costUsd / (p.weekPercent / 100)) * 10000) / 10000;
    if (ok(p.windowPercent) && r.window.costUsd > 0) this.l.limits.windowUsd = Math.round((r.window.costUsd / (p.windowPercent / 100)) * 10000) / 10000;
    this.save();
    return this.limits();
  }

  /** Remember that an alert went out (key like "week-80@<period start>"); true the first time. */
  alertOnce(key: string, now = Date.now()): boolean {
    if (this.l.alerts[key]) return false;
    this.l.alerts[key] = now;
    for (const [k, t] of Object.entries(this.l.alerts)) if (now - t > 14 * DAY) delete this.l.alerts[k];
    this.save();
    return true;
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.o.file), { recursive: true });
      fs.writeFileSync(this.o.file, JSON.stringify(this.l), "utf8");
    } catch {
      /* the ledger still holds in memory */
    }
  }

  private claudeFiles(cutoff: number): string[] {
    const root = path.join(this.o.claudeHome ?? process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), ".claude"), "projects");
    const out: string[] = [];
    let dirs: string[] = [];
    try {
      dirs = fs.readdirSync(root);
    } catch {
      return out;
    }
    for (const d of dirs) {
      const dir = path.join(root, d);
      let names: string[] = [];
      try {
        names = fs.readdirSync(dir).filter((n) => n.endsWith(".jsonl"));
      } catch {
        continue;
      }
      for (const n of names) {
        const f = path.join(dir, n);
        try {
          if (fs.statSync(f).mtimeMs >= cutoff) out.push(f);
        } catch {
          /* gone */
        }
      }
    }
    return out;
  }

  private codexFiles(cutoff: number): string[] {
    const root = path.join(this.o.codexHome ?? process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex"), "sessions");
    const out: string[] = [];
    const walk = (dir: string, depth: number) => {
      let ents: fs.Dirent[] = [];
      try {
        ents = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of ents) {
        const p = path.join(dir, e.name);
        if (e.isDirectory() && depth < 3) walk(p, depth + 1);
        else if (e.isFile() && e.name.startsWith("rollout-") && e.name.endsWith(".jsonl")) {
          try {
            if (fs.statSync(p).mtimeMs >= cutoff) out.push(p);
          } catch {
            /* gone */
          }
        }
      }
    };
    walk(root, 0);
    return out;
  }

  /** Read what was added since the last scan. At most one scan at a time and one a minute unless forced. */
  async scan(force = false, now = Date.now()): Promise<void> {
    // A forced scan while another runs waits for it (and then reads anything newer), so callers get full totals.
    if (this.inflight) {
      await this.inflight;
      if (!force) return;
    }
    if (!force && now - this.lastScan < 60_000) return;
    this.inflight = this.runScan(now).finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private inflight: Promise<void> | null = null;

  private async runScan(now: number): Promise<void> {
    this.scanning = true;
    try {
      const cutoff = now - KEEP_DAYS * DAY;
      const seen = new Set<string>();
      for (const f of this.claudeFiles(cutoff)) {
        seen.add(f);
        await this.readClaude(f);
      }
      for (const f of this.codexFiles(cutoff)) {
        seen.add(f);
        this.readCodex(f);
      }
      for (const f of Object.keys(this.l.files)) if (!seen.has(f) && this.l.files[f].lastAt < cutoff) delete this.l.files[f];
      this.lastScan = Date.now();
      this.save();
    } finally {
      this.scanning = false;
    }
  }

  private async readClaude(file: string): Promise<void> {
    let size: number;
    try {
      size = fs.statSync(file).size;
    } catch {
      return;
    }
    let st = this.l.files[file];
    if (st && st.size === size) return;
    if (!st || size < st.offset) st = this.l.files[file] = { size: 0, offset: 0, source: "claude", cwd: "", lastAt: 0, model: "", hours: {}, skills: {}, recentIds: [] };
    const ids = new Set(st.recentIds);
    const stream = fs.createReadStream(file, { start: st.offset, encoding: "utf8" });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    let read = st.offset;
    for await (const line of rl) {
      read += Buffer.byteLength(line, "utf8") + 1;
      const r = parseClaudeLine(line);
      if (!r) continue;
      if (r.id) {
        if (ids.has(r.id)) continue;
        ids.add(r.id);
      }
      const at = r.at || Date.now();
      const cwd = r.cwd ?? st.cwd;
      st.cwd = cwd;
      st.model = r.model;
      st.lastAt = Math.max(st.lastAt, at);
      const key: Key = `${Math.floor(at / HOUR) * HOUR}|${cwd}|${r.model}|claude`;
      st.hours[key] = addBucket(st.hours[key] ?? emptyBucket(), r.bucket);
      for (const s of r.skills) st.skills[s] = { uses: (st.skills[s]?.uses ?? 0) + 1, lastAt: at };
    }
    // A last line still being written is read again next time.
    st.offset = Math.min(read, size);
    st.size = size;
    st.recentIds = [...ids].slice(-200);
  }

  private readCodex(file: string): void {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(file);
    } catch {
      return;
    }
    const prev = this.l.files[file];
    if (prev && prev.size === stat.size) return;
    // A rollout keeps one running total: re-read it whole and replace this file's part.
    const u = codexRolloutUsage(file);
    let cwd = "";
    try {
      const head = fs.readFileSync(file, "utf8").slice(0, 8000);
      cwd = /"cwd":"((?:[^"\\]|\\.)*)"/.exec(head)?.[1]?.replace(/\\\\/g, "\\") ?? "";
    } catch {
      /* no cwd */
    }
    const at = stat.mtimeMs;
    const model = u?.models[0] ?? "codex";
    const hours: Record<Key, UsageBucket> = {};
    if (u) hours[`${Math.floor(at / HOUR) * HOUR}|${cwd}|${model}|codex`] = { inputTokens: u.inputTokens, outputTokens: u.outputTokens, cacheReadTokens: u.cacheReadTokens, cacheWriteTokens: u.cacheWriteTokens, costUsd: u.costUsd, messages: 1 };
    this.l.files[file] = { size: stat.size, offset: stat.size, source: "codex", cwd, lastAt: at, model, hours, skills: {}, recentIds: [] };
  }

  report(now = Date.now()): UsageReport {
    const lim = this.l.limits;
    const since5h = now - WINDOW_MS;
    const wk = weekStart(now, lim.weekResetDay, lim.weekResetHour);
    const today = new Date(now);
    today.setHours(0, 0, 0, 0);
    const monthStart = new Date(today.getFullYear(), today.getMonth(), 1).getTime();
    const window = emptyBucket();
    const week = emptyBucket();
    const day = emptyBucket();
    const month = emptyBucket();
    const days = new Map<string, UsageBucket>();
    const projMonth = new Map<string, UsageBucket>();
    const projWeek = new Map<string, UsageBucket>();
    const models = new Map<string, UsageBucket>();
    const sources = new Map<string, UsageBucket>();
    const sessions: UsageReport["topSessions"] = [];
    const skills = new Map<string, { uses: number; lastAt: number; projects: Set<string> }>();
    const rootCache = new Map<string, string>();
    const rootOf = (cwd: string) => {
      if (!cwd) return "(알 수 없음)";
      let r = rootCache.get(cwd);
      if (r === undefined) {
        r = this.o.rootOf?.(cwd) ?? cwd;
        rootCache.set(cwd, r);
      }
      return r;
    };
    const dayKey = (t: number) => {
      const d = new Date(t);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    };
    for (let t = today.getTime() - 13 * DAY; t <= today.getTime(); t += DAY) days.set(dayKey(t + 2 * HOUR), emptyBucket());
    for (const [file, st] of Object.entries(this.l.files)) {
      const fileTotal = emptyBucket();
      let fileWeek = 0;
      for (const [key, b] of Object.entries(st.hours)) {
        const [h, cwd, model, source] = key.split("|");
        const at = Number(h);
        addBucket(fileTotal, b);
        if (at + HOUR > since5h) addBucket(window, b);
        if (at >= monthStart) {
          addBucket(month, b);
          const r = rootOf(cwd);
          projMonth.set(r, addBucket(projMonth.get(r) ?? emptyBucket(), b));
        }
        if (at >= today.getTime()) addBucket(day, b);
        const dk = dayKey(at);
        if (days.has(dk)) addBucket(days.get(dk)!, b);
        if (at >= wk.since) {
          addBucket(week, b);
          fileWeek += b.costUsd;
          const r = rootOf(cwd);
          projWeek.set(r, addBucket(projWeek.get(r) ?? emptyBucket(), b));
          models.set(model, addBucket(models.get(model) ?? emptyBucket(), b));
          sources.set(source, addBucket(sources.get(source) ?? emptyBucket(), b));
        }
      }
      if (fileWeek > 0) sessions.push({ id: path.basename(file).replace(/\.jsonl$/, "").slice(0, 60), project: path.basename(rootOf(st.cwd)), model: st.model, lastAt: st.lastAt, costUsd: Math.round(fileWeek * 100) / 100, tokens: tokensOf(fileTotal) });
      for (const [name, s] of Object.entries(st.skills)) {
        const cur = skills.get(name) ?? { uses: 0, lastAt: 0, projects: new Set<string>() };
        cur.uses += s.uses;
        cur.lastAt = Math.max(cur.lastAt, s.lastAt);
        cur.projects.add(path.basename(rootOf(st.cwd)));
        skills.set(name, cur);
      }
    }
    const ru = this.o.runnerUsage?.();
    if (ru && (ru.inputTokens || ru.outputTokens)) sources.set("devhub", { ...emptyBucket(), inputTokens: ru.inputTokens, outputTokens: ru.outputTokens, messages: ru.calls });
    const pct = (used: number, lim: number | null) => (lim ? Math.round((used / lim) * 1000) / 10 : null);
    const weekPeriod = wk.resetsAt ? 7 * DAY : 7 * DAY;
    const elapsed = Math.max(HOUR, now - wk.since);
    const projected = lim.weekUsd && wk.resetsAt ? Math.round(((week.costUsd / elapsed) * weekPeriod / lim.weekUsd) * 1000) / 10 : null;
    const prompt = week.inputTokens + week.cacheReadTokens + week.cacheWriteTokens;
    const cacheRatio = prompt ? Math.round((week.cacheReadTokens / prompt) * 100) / 100 : 0;
    const sortedSessions = sessions.sort((a, b) => b.costUsd - a.costUsd).slice(0, 10);
    const report: UsageReport = {
      at: now,
      scanning: this.scanning,
      scannedFiles: Object.keys(this.l.files).length,
      window: { ...round(window), since: since5h, percent: pct(window.costUsd, lim.windowUsd) },
      week: { ...round(week), since: wk.since, percent: pct(week.costUsd, lim.weekUsd), projectedPercent: projected, resetsAt: wk.resetsAt },
      today: round(day),
      month: round(month),
      days: [...days.entries()].map(([d, b]) => ({ day: d, ...round(b) })),
      byProject: [...new Set([...projMonth.keys(), ...projWeek.keys()])]
        .map((root) => ({ root, name: path.basename(root) || root, month: round(projMonth.get(root) ?? emptyBucket()), week: round(projWeek.get(root) ?? emptyBucket()), budgetUsd: lim.projectMonthUsd[root] ?? null }))
        .sort((a, b) => b.month.costUsd - a.month.costUsd)
        .slice(0, 30),
      byModel: [...models.entries()].map(([model, b]) => ({ model, ...round(b) })).sort((a, b) => b.costUsd - a.costUsd),
      bySource: [...sources.entries()].map(([source, b]) => ({ source: source as "claude" | "codex" | "devhub", week: round(b) })),
      topSessions: sortedSessions,
      skills: [...skills.entries()].map(([name, s]) => ({ name, uses: s.uses, lastAt: s.lastAt, projects: [...s.projects].slice(0, 5) })).sort((a, b) => b.uses - a.uses).slice(0, 40),
      cacheRatio,
      tips: [],
      limits: this.limits(),
    };
    report.tips = tipsFor(report, ru?.brain ?? null);
    return report;
  }
}

/** Plain advice from the numbers; each says what to do. */
export function tipsFor(r: UsageReport, brain: string | null): UsageReport["tips"] {
  const tips: UsageReport["tips"] = [];
  if (r.week.projectedPercent !== null && r.week.projectedPercent >= 100 && r.week.resetsAt) {
    const per = r.week.costUsd / Math.max(1, r.at - r.week.since);
    const left = r.limits.weekUsd ? (r.limits.weekUsd - r.week.costUsd) / Math.max(per, 1e-9) : 0;
    tips.push({ level: "high", text: `이 속도면 주간 한도를 ${new Date(r.at + left).toLocaleString("ko-KR", { weekday: "short", hour: "2-digit" })}쯤 넘깁니다(예상 ${r.week.projectedPercent}%). 큰 작업은 미루거나 절약 모드를 켜세요` });
  }
  if (r.window.percent !== null && r.window.percent >= 80) tips.push({ level: "mid", text: `5시간 창의 ${r.window.percent}%를 썼습니다. 큰 작업은 창이 풀린 뒤에 시작하세요` });
  if (r.week.costUsd > 1 && r.cacheRatio < 0.6) tips.push({ level: "mid", text: `캐시에서 읽은 비율이 ${Math.round(r.cacheRatio * 100)}%로 낮습니다. 대화를 자주 새로 열거나, CLAUDE.md·첫 지시가 자주 바뀌면 낮아집니다. 같은 일은 한 대화에서 이어 하세요` });
  const top = r.byModel[0];
  if (top && r.week.costUsd > 1 && /opus|fable/.test(top.model) && top.costUsd / r.week.costUsd > 0.7) tips.push({ level: "low", text: `이번 주 ${Math.round((top.costUsd / r.week.costUsd) * 100)}%가 ${top.model}입니다. 요약·분류·문서는 작업반에서 Haiku·Sonnet이 맡게 하면 줄어듭니다` });
  const big = r.topSessions[0];
  if (big && r.week.costUsd > 1 && big.costUsd / r.week.costUsd > 0.25) tips.push({ level: "low", text: `대화 하나(${big.project}, ${big.model})가 이번 주의 ${Math.round((big.costUsd / r.week.costUsd) * 100)}%입니다. 길어진 대화는 /compact 하거나 인계 기록을 남기고 새로 여세요` });
  if (brain === "claude-cli") tips.push({ level: "low", text: "관제 판단 엔진이 claude -p라 호출마다 3~4만 토큰이 붙습니다. API 키를 넣으면 훨씬 적게 듭니다" });
  for (const p of r.byProject) if (p.budgetUsd && p.month.costUsd >= p.budgetUsd * 0.8) tips.push({ level: p.month.costUsd >= p.budgetUsd ? "high" : "mid", text: `${p.name}: 이번 달 $${p.month.costUsd.toFixed(2)} / 예산 $${p.budgetUsd}` });
  if (r.limits.weekUsd === null) tips.push({ level: "low", text: "한도가 아직 없습니다. Claude 앱의 사용량 %를 넣어 보정하면 남은 양과 예상이 보입니다" });
  const rank = { high: 0, mid: 1, low: 2 } as const;
  return tips.sort((a, b) => rank[a.level] - rank[b.level]);
}

export function usageText(r: UsageReport): string {
  const lines = [
    `5시간 창: $${r.window.costUsd.toFixed(2)}${r.window.percent !== null ? ` (${r.window.percent}%)` : ""} · 주간: $${r.week.costUsd.toFixed(2)}${r.week.percent !== null ? ` (${r.week.percent}%, 예상 ${r.week.projectedPercent ?? "-"}%)` : ""} · 오늘 $${r.today.costUsd.toFixed(2)} · 이번 달 $${r.month.costUsd.toFixed(2)}`,
    `캐시 비율 ${Math.round(r.cacheRatio * 100)}% · 모델: ${r.byModel.slice(0, 3).map((m) => `${m.model} $${m.costUsd.toFixed(2)}`).join(", ") || "-"}`,
    `프로젝트(이번 주): ${r.byProject.filter((p) => p.week.costUsd > 0).slice(0, 5).map((p) => `${p.name} $${p.week.costUsd.toFixed(2)}`).join(", ") || "-"}`,
  ];
  for (const t of r.tips.slice(0, 4)) lines.push(`- [${t.level}] ${t.text}`);
  lines.push("(금액은 API 정가 환산: 구독 요금제에서는 청구액이 아니라 쓰임의 크기)");
  return lines.join("\n");
}
