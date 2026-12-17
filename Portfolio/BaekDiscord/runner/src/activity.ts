import fs from "node:fs";
import path from "node:path";
import type { SupervisorEvent } from "./protocol.js";
import { redactSecrets } from "./security.js";

/**
 * 활동 기록 (docs/designs/devhub-library-agents.md 4절): every move, one line each — when, who (a person,
 * an account, an agent, the control AI, the runner), what kind, where, the result and related ids.
 * One JSON-lines file per local day under the runner's data folder; secrets are masked before writing.
 * Nothing here leaves the PC. The day's journal ("오늘 한 일") is built from the same lines.
 */

export type WhoKind = "person" | "account" | "agent" | "supervisor" | "system";

export interface ActivityInput {
  who: string;
  whoKind: WhoKind;
  /** Dotted kind: session.start, report.review, share.create, claim, tell … */
  kind: string;
  root?: string | null;
  path?: string | null;
  text: string;
  result?: "ok" | "fail" | null;
  refs?: Record<string, string>;
}

export interface ActivityRecord extends ActivityInput {
  id: string;
  at: number;
  root: string | null;
  path: string | null;
  result: "ok" | "fail" | null;
  refs: Record<string, string>;
}

export interface ActivityQuery {
  from?: number | null;
  to?: number | null;
  who?: string | null;
  /** Exact kind or a prefix ending in "." ("session." matches session.start and session.end); "session" matches both too. */
  kind?: string | null;
  root?: string | null;
  q?: string | null;
  limit?: number;
}

const MAX_TEXT = 2000;
const MAX_LINE = 6000;
const MAX_DAYS_SCAN = 120;
const DAY_RE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;
const WHO_KINDS: WhoKind[] = ["person", "account", "agent", "supervisor", "system"];

/** Local calendar day, as the file name and the journal use it. */
export function dayOf(t: number): string {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Start of a local day "YYYY-MM-DD" in ms. */
export function dayStart(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d).getTime();
}

const one = (s: unknown, max: number): string => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const normRoot = (r: string | null | undefined) => (r ? path.resolve(r).replace(/\\/g, "/").toLowerCase() : null);

function kindMatches(kind: string, want: string): boolean {
  if (!want) return true;
  if (want.endsWith(".")) return kind.startsWith(want);
  return kind === want || kind.startsWith(`${want}.`);
}

export class ActivityLog {
  private seq = 0;

  constructor(private readonly dir: string, private readonly now: () => number = Date.now) {}

  /** Appends one record. Never throws: a full disk must not stop the work it records. */
  record(input: ActivityInput): ActivityRecord | null {
    const at = this.now();
    const rec: ActivityRecord = {
      id: `a-${at.toString(36)}-${(this.seq++).toString(36)}`,
      at,
      who: one(input.who, 80) || "알 수 없음",
      whoKind: WHO_KINDS.includes(input.whoKind) ? input.whoKind : "system",
      kind: one(input.kind, 60).replace(/[^\w.-]/g, "") || "other",
      root: input.root ? path.resolve(input.root) : null,
      path: input.path ? one(input.path, 300) : null,
      text: redactSecrets(one(input.text, MAX_TEXT)),
      result: input.result === "ok" || input.result === "fail" ? input.result : null,
      refs: Object.fromEntries(Object.entries(input.refs ?? {}).slice(0, 8).map(([k, v]) => [one(k, 30), redactSecrets(one(v, 200))])),
    };
    let line = JSON.stringify(rec);
    if (line.length > MAX_LINE) {
      rec.text = rec.text.slice(0, Math.max(100, rec.text.length - (line.length - MAX_LINE) - 10));
      line = JSON.stringify(rec);
    }
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.appendFileSync(path.join(this.dir, `${dayOf(at)}.jsonl`), `${line}\n`, { mode: 0o600 });
      return rec;
    } catch {
      return null;
    }
  }

  /** Days that have a file, newest first. */
  days(): string[] {
    try {
      return fs
        .readdirSync(this.dir)
        .map((f) => DAY_RE.exec(f)?.[1])
        .filter((d): d is string => Boolean(d))
        .sort()
        .reverse();
    } catch {
      return [];
    }
  }

  private readDay(day: string): ActivityRecord[] {
    let raw = "";
    try {
      raw = fs.readFileSync(path.join(this.dir, `${day}.jsonl`), "utf8");
    } catch {
      return [];
    }
    const out: ActivityRecord[] = [];
    for (const l of raw.split("\n")) {
      if (!l.trim()) continue;
      try {
        out.push(JSON.parse(l) as ActivityRecord);
      } catch {
        /* a torn last line */
      }
    }
    return out;
  }

  /** Newest first, across days, filtered. */
  query(o: ActivityQuery = {}): ActivityRecord[] {
    const limit = Math.max(1, Math.min(o.limit ?? 200, 5000));
    const from = o.from ?? null;
    const to = o.to ?? null;
    const root = normRoot(o.root);
    const who = o.who?.trim().toLowerCase() || null;
    const q = o.q?.trim().toLowerCase() || null;
    const out: ActivityRecord[] = [];
    let scanned = 0;
    for (const day of this.days()) {
      const start = dayStart(day);
      if (from !== null && start + 86_400_000 <= from) break;
      if (to !== null && start > to) continue;
      if (++scanned > MAX_DAYS_SCAN) break;
      const recs = this.readDay(day);
      for (let i = recs.length - 1; i >= 0; i--) {
        const r = recs[i];
        if (from !== null && r.at < from) continue;
        if (to !== null && r.at > to) continue;
        if (who && r.who.toLowerCase() !== who) continue;
        if (o.kind && !kindMatches(r.kind, o.kind)) continue;
        if (root && normRoot(r.root) !== root && !(normRoot(r.root) ?? "").startsWith(`${root}/`)) continue;
        if (q && !`${r.text} ${r.path ?? ""} ${r.who} ${r.kind}`.toLowerCase().includes(q)) continue;
        out.push(r);
        if (out.length >= limit) return out;
      }
    }
    return out.sort((a, b) => b.at - a.at);
  }

  /** "오늘 한 일": the day's records grouped by project, then by who; counts per kind; failures listed. */
  journal(day: string, o: { root?: string | null } = {}): string {
    const root = normRoot(o.root);
    const recs = this.readDay(day).filter((r) => !root || normRoot(r.root) === root || (normRoot(r.root) ?? "").startsWith(`${root}/`));
    const lines = [`# ${day} 한 일`, ""];
    if (!recs.length) return [...lines, "기록이 없습니다."].join("\n");
    const fails = recs.filter((r) => r.result === "fail");
    lines.push(`움직임 ${recs.length}개 · 사람과 에이전트 ${new Set(recs.map((r) => r.who)).size}명 · 실패 ${fails.length}개`, "");
    const byProject = new Map<string, ActivityRecord[]>();
    for (const r of recs) {
      const k = r.root ? path.basename(r.root) : "(프로젝트 밖)";
      byProject.set(k, [...(byProject.get(k) ?? []), r]);
    }
    const time = (t: number) => new Date(t).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });
    for (const [proj, rs] of [...byProject.entries()].sort((a, b) => b[1].length - a[1].length)) {
      lines.push(`## ${proj}`);
      const byWho = new Map<string, ActivityRecord[]>();
      for (const r of rs) byWho.set(r.who, [...(byWho.get(r.who) ?? []), r]);
      for (const [who, ws] of [...byWho.entries()].sort((a, b) => b[1].length - a[1].length)) {
        const kinds = new Map<string, number>();
        for (const r of ws) kinds.set(r.kind, (kinds.get(r.kind) ?? 0) + 1);
        const label = ws[0].whoKind === "agent" ? " (에이전트)" : ws[0].whoKind === "supervisor" ? " (관제 AI)" : ws[0].whoKind === "account" ? " (계정)" : "";
        lines.push(`### ${who}${label} · ${ws.length}개`);
        lines.push(`- 종류: ${[...kinds.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(", ")}`);
        const ok = ws.filter((r) => r.result !== "fail");
        const shown = ok.slice(-8);
        for (const r of shown) lines.push(`- ${time(r.at)} ${r.text}${r.path ? ` (${r.path})` : ""}`);
        if (ok.length > shown.length) lines.push(`- … 외 ${ok.length - shown.length}개`);
      }
      lines.push("");
    }
    if (fails.length) {
      lines.push("## 실패");
      for (const r of fails) lines.push(`- ${time(r.at)} ${r.who} · ${r.kind}: ${r.text}${r.root ? ` (${path.basename(r.root)})` : ""}`);
    }
    return lines.join("\n").trimEnd() + "\n";
  }

  /** CSV of a query (UTF-8 with BOM so a spreadsheet opens the Korean text right). */
  exportCsv(o: ActivityQuery = {}): string {
    const esc = (v: unknown) => {
      const s = String(v ?? "");
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const head = ["시각", "누가", "누가_종류", "종류", "프로젝트", "파일", "내용", "결과", "관련"];
    const rows = this.query({ ...o, limit: o.limit ?? 5000 }).map((r) =>
      [new Date(r.at).toISOString(), r.who, r.whoKind, r.kind, r.root ?? "", r.path ?? "", r.text, r.result ?? "", Object.entries(r.refs).map(([k, v]) => `${k}=${v}`).join(" ")].map(esc).join(","),
    );
    return `﻿${[head.join(","), ...rows].join("\r\n")}\r\n`;
  }
}

/** Kinds read from the wording of the runner's existing supervisor log lines (mirrored into the activity log). */
const EVENT_KINDS: Array<[RegExp, string]> = [
  [/접속 계정/, "account"],
  [/자료실에 넣음|노션에서 자료/, "library.add"],
  [/자료 공개 범위/, "library.visibility"],
  [/서명 키/, "identity.publish"],
  [/공유 링크/, "share.create"],
  [/브랜치 지움/, "branch.delete"],
  [/기억 제안/, "memory.propose"],
  [/코드 위치 메모/, "where.memo"],
  [/보고서/, "report"],
  [/세션.*(시작|띄움|만듦)/, "session.start"],
  [/세션.*(끝|종료|멈춤|정리)/, "session.end"],
  [/(입력|보냄)/, "session.input"],
  [/잠금|인증/, "auth"],
  [/hook/, "hook"],
  [/정책|policy/i, "policy"],
  [/연결|이었습니다/, "link"],
];

/** A supervisor log line as an activity record (null for chatter not worth keeping, like plain info from the loop). */
export function fromSupervisorEvent(ev: SupervisorEvent): ActivityInput | null {
  if (ev.level === "info" && ev.actor === "supervisor") return null;
  const kind = EVENT_KINDS.find(([re]) => re.test(ev.message))?.[1] ?? `supervisor.${ev.level}`;
  const who = ev.actor === "human" ? "사람" : ev.actor === "chat" ? "관제 대화" : ev.actor === "supervisor" ? "관제 AI" : "러너";
  const whoKind: WhoKind = ev.actor === "human" ? "person" : ev.actor === "system" ? "system" : "supervisor";
  return {
    who,
    whoKind,
    kind,
    text: ev.message,
    result: ev.level === "error" ? "fail" : null,
    refs: ev.sessionId ? { session: ev.sessionId, event: String(ev.id) } : { event: String(ev.id) },
  };
}
