import crypto from "node:crypto";
import type { ChangeReport, RadarItem, SharedSkill, SupervisorEvent, WorkLogEntry } from "./protocol.js";
import { redactSecrets } from "./security.js";

/**
 * 막힘 레이더 (PainPointer 방식): the places where the AIs and the person keep getting stuck, drawn
 * from what the runner already records — warnings and errors in the event log, failed sessions, and
 * cross-reviews that sent work back.
 *
 * Borrowed from PainPointer: one normalized signature per pain (numbers, paths, ids and quotes removed),
 * at most RADAR_CAP sightings per session (one loud session is not a pattern, like AUTHOR_CAP), the share
 * of the busiest day shown so one bad day is not mistaken for a habit, and evidence quoted as it was.
 * Promotion (a troubleshooting entry, a shared skill, a task) is left to a person.
 */

export const RADAR_CAP = 3;
export const RADAR_DAYS = 14;
const DAY = 86_400_000;

/** Same pain, same signature: strip what changes between occurrences. */
export function signatureOf(text: string): string {
  return redactSecrets(text)
    .toLowerCase()
    .replace(/[a-z]:[\\/][^\s"'`)]+/gi, "<path>")
    .replace(/(?:\.{0,2}\/)?(?:[\w.-]+\/)+[\w.-]+/g, "<path>")
    .replace(/\b[0-9a-f]{7,40}\b/g, "<id>")
    .replace(/\b[a-z]?-?[0-9a-f]{4,}-[0-9a-f-]{4,}\b/g, "<id>")
    .replace(/["'`][^"'`]{0,80}["'`]/g, "<q>")
    .replace(/\d+(?:\.\d+)?/g, "<n>")
    .replace(/세션 <id>|session <id>/g, "세션")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

/** Events that are not friction: the runner's own bookkeeping. */
const NOISE = /인계 기록 저장|세션 생성|대기열에 넣음|터널|알림 시험|기억 (제안|확정)|MCP 연결 주소|보고서 (만듦|동의|커밋)/;

export interface RadarInput {
  events: SupervisorEvent[];
  worklog: WorkLogEntry[];
  now?: number;
}

interface Sighting {
  at: number;
  session: string | null;
  text: string;
  source: RadarItem["sources"][number];
  folder: string | null;
}

export function sightings(input: RadarInput): Sighting[] {
  const now = input.now ?? Date.now();
  const since = now - RADAR_DAYS * DAY;
  const folderOf = new Map(input.worklog.map((e) => [e.id, e.worktree?.original ?? e.cwd]));
  const out: Sighting[] = [];
  for (const e of input.events) {
    if (e.ts < since || (e.level !== "warn" && e.level !== "error") || NOISE.test(e.message)) continue;
    out.push({ at: e.ts, session: e.sessionId, text: e.message, source: "event", folder: e.sessionId ? folderOf.get(e.sessionId) ?? null : null });
  }
  for (const w of input.worklog) {
    if (w.endedAt < since) continue;
    const folder = w.worktree?.original ?? w.cwd;
    if (w.status === "error" || (w.exitCode !== null && w.exitCode !== 0)) {
      const line = [...w.tail].reverse().find((l) => /error|fail|exception|오류|실패|못|denied|not found|cannot/i.test(l)) ?? w.tail[w.tail.length - 1] ?? w.summary;
      if (line) out.push({ at: w.endedAt, session: w.id, text: line, source: "failed", folder });
    }
    for (const r of w.reviews ?? []) {
      if (r.verdict !== "fail") continue;
      for (const f of (r.findings ?? []).slice(0, 3)) out.push({ at: r.endedAt ?? w.endedAt, session: w.id, text: `검토 지적: ${findingText(f)}`, source: "review", folder });
    }
  }
  return out;
}

function findingText(f: unknown): string {
  if (typeof f === "string") return f;
  const o = (f ?? {}) as Record<string, unknown>;
  return String(o.text ?? o.issue ?? o.summary ?? o.title ?? "");
}

export function radar(input: RadarInput, limit = 20): RadarItem[] {
  const groups = new Map<string, Sighting[]>();
  for (const s of sightings(input)) {
    const sig = signatureOf(s.text);
    if (sig.length < 6) continue;
    groups.set(sig, [...(groups.get(sig) ?? []), s]);
  }
  const items: RadarItem[] = [];
  for (const [sig, list] of groups) {
    const perSession = new Map<string, number>();
    let count = 0;
    for (const s of list) {
      const k = s.session ?? "-";
      const n = perSession.get(k) ?? 0;
      if (n < RADAR_CAP) count += 1;
      perSession.set(k, n + 1);
    }
    const days = new Map<string, number>();
    for (const s of list) {
      const d = new Date(s.at).toISOString().slice(0, 10);
      days.set(d, (days.get(d) ?? 0) + 1);
    }
    const sorted = [...list].sort((a, b) => b.at - a.at);
    items.push({
      id: `p-${crypto.createHash("sha1").update(sig).digest("hex").slice(0, 8)}`,
      signature: sig,
      title: redactSecrets(sorted[0].text).replace(/\s+/g, " ").slice(0, 140),
      count,
      rawCount: list.length,
      sessions: perSession.size,
      firstAt: Math.min(...list.map((s) => s.at)),
      lastAt: sorted[0].at,
      peakShare: Math.max(...days.values()) / list.length,
      sources: [...new Set(list.map((s) => s.source))],
      evidence: sorted.slice(0, 3).map((s) => ({ at: s.at, session: s.session, text: redactSecrets(s.text).slice(0, 300) })),
      folders: [...new Set(list.map((s) => s.folder).filter((f): f is string => !!f))].slice(0, 4),
    });
  }
  // A pain counts when it comes back: at least two sightings, from more than one session or day.
  return items
    .filter((i) => i.count >= 2)
    .sort((a, b) => b.count - a.count || b.sessions - a.sessions || b.lastAt - a.lastAt)
    .slice(0, limit);
}

export function radarText(items: RadarItem[]): string {
  if (!items.length) return "최근 2주 동안 반복된 막힘이 없습니다";
  return items
    .slice(0, 8)
    .map((i) => `- [${i.id}] ${i.count}번(세션 ${i.sessions}개${i.peakShare > 0.6 && i.rawCount >= 3 ? ", 한 날에 몰림" : ""}) ${i.title}`)
    .join("\n");
}

/** A troubleshooting-entry draft (docs/playbook format) from a radar item. Cause and fix stay empty: they are not known yet. */
export function playbookDraft(i: RadarItem): { title: string; tags: string[]; symptom: string; cause: string; fix: string; example: string; related: string[] } {
  return {
    title: i.title.slice(0, 80),
    tags: ["막힘레이더", ...i.sources],
    symptom: i.evidence.map((e) => e.text).join("\n"),
    cause: "",
    fix: "",
    example: `최근 ${RADAR_DAYS}일 ${i.count}번, 세션 ${i.sessions}개${i.folders.length ? ` · ${i.folders.join(", ")}` : ""}`,
    related: [],
  };
}

/** 주간 다이제스트 (Recomander 방식): fixed slots, each with what to do next. */
export function digestText(input: { reports: ChangeReport[]; skills: Array<{ root: string; skills: SharedSkill[] }>; radar: RadarItem[]; worklog: WorkLogEntry[]; now?: number; days?: number }): string {
  const now = input.now ?? Date.now();
  const days = input.days ?? 7;
  const since = now - days * DAY;
  const recent = input.reports.filter((r) => r.createdAt >= since);
  const waiting = input.reports.filter((r) => r.status === "open" || r.status === "approved");
  const committed = recent.filter((r) => r.status === "committed");
  const work = input.worklog.filter((w) => w.endedAt >= since);
  const cost = work.reduce((n, w) => n + (w.usage?.costUsd ?? 0), 0);
  const pendingSkills = input.skills.flatMap((p) => p.skills.flatMap((s) => s.versions.filter((v) => v.state === "proposed").map((v) => `${s.name} v${v.v}(${v.by})`)));
  const lines = [`[DevHub] 지난 ${days}일 다이제스트`];
  lines.push(`1. 작업: 세션 ${work.length}개, 실패 ${work.filter((w) => w.status === "error" || (w.exitCode ?? 0) !== 0).length}개${cost ? `, 추정 $${cost.toFixed(2)}` : ""}`);
  lines.push(`2. 변경 보고서: 새로 ${recent.length}개, 커밋 ${committed.length}개, 기다림 ${waiting.length}개`);
  for (const r of waiting.slice(0, 4)) lines.push(`   - ${r.title} (${r.status === "approved" ? "커밋만 남음" : `동의 ${r.reviews.filter((v) => v.verdict === "approve").length}/${r.requiredApprovals}`}${r.risk === "high" ? ", 위험 높음" : ""})`);
  lines.push(`3. 반복된 막힘: ${input.radar.length}개`);
  for (const i of input.radar.slice(0, 3)) lines.push(`   - ${i.count}번 · ${i.title.slice(0, 70)}`);
  lines.push(`4. 스킬 승인 기다림: ${pendingSkills.length ? pendingSkills.slice(0, 5).join(", ") : "없음"}`);
  const next = waiting.find((r) => r.status === "approved") ? "동의 받은 보고서를 커밋하세요" : waiting.length ? "기다리는 보고서를 읽고 동의하거나 의견을 남기세요" : input.radar[0] ? `가장 잦은 막힘을 난제 사전이나 스킬로 남기세요: ${input.radar[0].title.slice(0, 50)}` : "할 일 없음";
  lines.push(`다음: ${next}`);
  return lines.join("\n");
}
