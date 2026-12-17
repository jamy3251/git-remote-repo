"use client";

import { useCallback, useEffect, useState } from "react";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { API_PREFIX, runnerFetch } from "@/lib/runner/settings";

/** One line of the activity log (runner/src/activity.ts). */
interface ActivityRecord {
  id: string;
  at: number;
  who: string;
  whoKind: "person" | "account" | "agent" | "supervisor" | "system";
  kind: string;
  root: string | null;
  path: string | null;
  text: string;
  result: "ok" | "fail" | null;
  refs: Record<string, string>;
}

/** What /me/learn returns (runner/src/learnme.ts). */
interface LearnView {
  profile: {
    days: number;
    sessions: number;
    sessionsPerDay: number;
    features: Array<{ kind: string; count: number }>;
    presets: Array<{ preset: string; count: number; failed: number }>;
    hours: number[];
    peak: [number, number] | null;
    failures: Array<{ kind: string; count: number }>;
    folders: Array<{ folder: string; count: number }>;
    words: Array<{ word: string; count: number }>;
  };
  suggestions: Array<{ tool: string; version: string; url: string; line: string; topic: string; why: string }>;
  notes: Array<{ id: string; text: string; source: string; state: "proposed" | "confirmed" | "rejected" }>;
  sources?: Array<{ name: string; ok: boolean; error: string | null }>;
}

const WHO_LABEL: Record<ActivityRecord["whoKind"], string> = { person: "사람", account: "계정", agent: "에이전트", supervisor: "관제 AI", system: "러너" };
const RANGES: Array<{ id: string; label: string; days: number }> = [
  { id: "today", label: "오늘", days: 0 },
  { id: "week", label: "7일", days: 7 },
  { id: "month", label: "30일", days: 30 },
];

const localDay = (t: number) => {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const startOfToday = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};
const clock = (t: number) => {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const base = (p: string | null) => (p ? p.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? p : "");

/**
 * 활동 기록: every move by people, accounts, agents and the control AI, filtered and searched,
 * with the day's journal; and 나를 배우는 에이전트: how this person works and the notes they keep.
 */
export function ActivityView({ runner }: { runner: RunnerApi }) {
  const { settings, status, info } = runner;
  const [range, setRange] = useState("today");
  const [who, setWho] = useState("");
  const [kind, setKind] = useState("");
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [records, setRecords] = useState<ActivityRecord[] | null>(null);
  const [journal, setJournal] = useState<string | null>(null);
  const [learn, setLearn] = useState<LearnView | null>(null);
  const [edit, setEdit] = useState<{ id: string; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  const params = useCallback(() => {
    const days = RANGES.find((r) => r.id === range)?.days ?? 0;
    const from = days ? Date.now() - days * 86_400_000 : startOfToday();
    const sp = new URLSearchParams({ from: String(from), limit: "300" });
    if (who.trim()) sp.set("who", who.trim());
    if (kind.trim()) sp.set("kind", kind.trim());
    if (query.trim()) sp.set("q", query.trim());
    return sp;
  }, [range, who, kind, query]);

  useEffect(() => {
    if (status !== "open" || info?.demo) return;
    let stale = false;
    void runnerFetch<{ records: ActivityRecord[] }>(settings, `/activity?${params().toString()}`)
      .then((r) => !stale && (setRecords(r.records), setErr(null)))
      .catch((e: Error) => !stale && setErr(e.message));
    return () => {
      stale = true;
    };
  }, [status, info?.demo, settings, params, tick]);

  useEffect(() => {
    if (status !== "open" || info?.demo) return;
    let stale = false;
    void runnerFetch<LearnView>(settings, "/me/learn")
      .then((r) => !stale && setLearn(r))
      .catch(() => !stale && setLearn(null));
    return () => {
      stale = true;
    };
  }, [status, info?.demo, settings, tick]);

  async function openJournal() {
    setBusy("journal");
    try {
      const r = await runnerFetch<{ markdown: string }>(settings, `/activity/journal?day=${localDay(Date.now())}`);
      setJournal(r.markdown);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function downloadCsv() {
    setBusy("csv");
    try {
      const res = await fetch(new URL(`${API_PREFIX}/activity/export?${params().toString()}`, settings.url).toString(), {
        headers: { authorization: `Bearer ${settings.token}`, "ngrok-skip-browser-warning": "1" },
      });
      if (!res.ok) throw new Error(`내보내기 실패 (${res.status})`);
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = `devhub-activity-${localDay(Date.now())}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function decide(id: string, action: "confirm" | "reject" | "edit", text?: string) {
    setBusy(`note-${id}`);
    try {
      await runnerFetch(settings, `/me/notes/${encodeURIComponent(id)}/${action}`, { method: "POST", body: JSON.stringify(text === undefined ? {} : { text }) });
      setEdit(null);
      setTick((n) => n + 1);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  if (info?.demo) return <p className="card px-3 py-6 text-center text-sm text-muted">데모에서는 활동 기록을 볼 수 없습니다.</p>;
  if (status !== "open") return <p className="card px-3 py-6 text-center text-sm text-muted">러너에 연결되면 표시됩니다</p>;

  const fails = records?.filter((r) => r.result === "fail").length ?? 0;
  const p = learn?.profile;
  const maxHour = p ? Math.max(1, ...p.hours) : 1;
  const open = learn?.notes.filter((n) => n.state === "proposed") ?? [];
  const kept = learn?.notes.filter((n) => n.state === "confirmed") ?? [];

  return (
    <div className="space-y-3">
      <section className="card">
        <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5">
          <h3 className="text-sm font-medium">활동 기록</h3>
          <span className="text-xs text-muted">{records ? `${records.length}개${fails ? ` · 실패 ${fails}개` : ""}` : "불러오는 중…"}</span>
          <span className="ml-auto flex gap-1.5">
            <button className="btn min-h-8 text-xs" disabled={!!busy} onClick={() => void openJournal()}>
              {busy === "journal" ? "만드는 중…" : "오늘 일지"}
            </button>
            <button className="btn min-h-8 text-xs" disabled={!!busy} onClick={() => void downloadCsv()}>
              {busy === "csv" ? "받는 중…" : "CSV로 내보내기"}
            </button>
          </span>
        </header>
        <form
          className="flex flex-wrap items-end gap-2 border-b border-border px-3 py-2"
          onSubmit={(e) => {
            e.preventDefault();
            setQuery(q);
            setTick((n) => n + 1);
          }}
        >
          <div className="flex gap-1" role="group" aria-label="기간">
            {RANGES.map((r) => (
              <button key={r.id} type="button" className={`btn min-h-8 text-xs ${range === r.id ? "btn-primary" : ""}`} onClick={() => setRange(r.id)}>
                {r.label}
              </button>
            ))}
          </div>
          <label className="flex flex-col gap-1 text-[11px] text-muted">
            사람·에이전트
            <input className="input min-h-8 w-32 text-xs text-foreground" value={who} placeholder="이름 그대로" onChange={(e) => setWho(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1 text-[11px] text-muted">
            종류
            <input className="input min-h-8 w-32 text-xs text-foreground" value={kind} placeholder="session, report…" onChange={(e) => setKind(e.target.value)} />
          </label>
          <label className="flex min-w-40 flex-1 flex-col gap-1 text-[11px] text-muted">
            검색
            <input className="input min-h-8 text-xs text-foreground" value={q} placeholder="내용·파일 이름" onChange={(e) => setQ(e.target.value)} />
          </label>
          <button className="btn min-h-8 text-xs" type="submit">
            찾기
          </button>
        </form>
        {err && <p className="px-3 pt-2 text-xs text-danger">{err}</p>}
        {records && !records.length && <p className="px-3 py-3 text-xs text-muted">이 조건의 기록이 없습니다.</p>}
        <ul className="max-h-[28rem] divide-y divide-border/70 overflow-y-auto">
          {records?.map((r) => (
            <li key={r.id} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 px-3 py-1.5 text-[13px]">
              <span className="w-20 shrink-0 font-mono text-[11px] text-muted">{clock(r.at)}</span>
              <span className="font-medium">{r.who}</span>
              <span className="text-[11px] text-muted">{WHO_LABEL[r.whoKind] ?? r.whoKind}</span>
              <span className="rounded border border-border px-1 font-mono text-[10px] text-muted">{r.kind}</span>
              {r.result === "fail" && <span className="rounded border border-danger/60 px-1 text-[10px] text-danger">실패</span>}
              <span className="min-w-0 basis-full pl-[5.5rem] text-xs sm:basis-auto sm:pl-0">
                {r.text}
                {(r.root || r.path) && <span className="text-muted"> · {[base(r.root), r.path].filter(Boolean).join(" / ")}</span>}
              </span>
            </li>
          ))}
        </ul>
        {journal && (
          <div className="border-t border-border px-3 py-2">
            <div className="mb-1 flex items-center gap-2">
              <span className="text-xs font-medium">오늘 일지</span>
              <button className="btn ml-auto min-h-7 text-[11px]" onClick={() => setJournal(null)}>
                닫기
              </button>
            </div>
            <pre className="max-h-80 overflow-y-auto whitespace-pre-wrap font-sans text-xs leading-5">{journal}</pre>
          </div>
        )}
      </section>

      <section className="card">
        <header className="flex flex-wrap items-baseline gap-2 border-b border-border px-3 py-2.5">
          <h3 className="text-sm font-medium">나를 배우는 에이전트</h3>
          <span className="text-xs text-muted">이 PC의 기록과 도구 패치노트로 만든 메모. 확인한 줄만 세션 지시 앞에 붙습니다. 밖으로 보내지 않습니다.</span>
        </header>
        {!learn && <p className="px-3 py-3 text-xs text-muted">불러오는 중…</p>}
        {p && (
          <div className="grid gap-3 px-3 py-2 text-xs sm:grid-cols-2">
            <div className="space-y-1">
              <p>
                최근 {p.days}일 세션 {p.sessions}개 · 하루 {p.sessionsPerDay}개{p.peak ? ` · 주로 ${p.peak[0]}시~${p.peak[1]}시` : ""}
              </p>
              <div className="flex h-10 items-end gap-px" aria-label="시간대별 활동">
                {p.hours.map((h, i) => (
                  <span key={i} title={`${i}시 ${h}`} className="flex-1 rounded-t-sm bg-accent/60" style={{ height: `${Math.max(2, (h / maxHour) * 100)}%` }} />
                ))}
              </div>
              <div className="flex justify-between font-mono text-[10px] text-muted">
                <span>0시</span>
                <span>12시</span>
                <span>23시</span>
              </div>
              {p.presets.length > 0 && <p className="text-muted">에이전트: {p.presets.map((x) => `${x.preset} ${x.count}번${x.failed ? `(실패 ${x.failed})` : ""}`).join(", ")}</p>}
              {p.failures.length > 0 && <p className="text-muted">잦은 실패: {p.failures.slice(0, 4).map((f) => `${f.kind} ${f.count}`).join(", ")}</p>}
              {p.folders.length > 0 && <p className="text-muted">자주 고치는 곳: {p.folders.slice(0, 4).map((f) => f.folder).join(", ")}</p>}
              {p.features.length > 0 && <p className="text-muted">자주 하는 일: {p.features.slice(0, 5).map((f) => `${f.kind} ${f.count}`).join(", ")}</p>}
            </div>
            <div className="space-y-1">
              <p className="font-medium">내 사용과 맞닿는 패치노트</p>
              {learn.suggestions.length === 0 && <p className="text-muted">{learn.sources?.some((s) => !s.ok) ? "패치노트를 받지 못했습니다. 잠시 뒤 다시 보세요." : "지금 쓰는 것과 맞닿는 변경이 없습니다."}</p>}
              <ul className="space-y-1">
                {learn.suggestions.map((s, i) => (
                  <li key={i}>
                    <a className="underline decoration-border underline-offset-2 hover:text-accent" href={s.url} target="_blank" rel="noreferrer">
                      {s.line}
                    </a>
                    <span className="block text-[11px] text-muted">{s.why}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
        {learn && (
          <div className="border-t border-border px-3 py-2 text-[13px]">
            <p className="mb-1 text-xs font-medium">
              나에 대한 메모 <span className="text-muted">확인 {kept.length} · 제안 {open.length}</span>
            </p>
            {!learn.notes.filter((n) => n.state !== "rejected").length && <p className="text-xs text-muted">아직 메모가 없습니다. 기록이 쌓이면 제안이 생깁니다.</p>}
            <ul className="divide-y divide-border/70">
              {[...open, ...kept].map((n) => (
                <li key={n.id} className="flex flex-wrap items-center gap-2 py-1.5">
                  {edit?.id === n.id ? (
                    <input className="input min-h-8 flex-1 text-xs" value={edit.text} onChange={(e) => setEdit({ id: n.id, text: e.target.value })} />
                  ) : (
                    <span className={`flex-1 text-xs ${n.state === "proposed" ? "text-muted" : ""}`}>{n.text}</span>
                  )}
                  <span className="text-[10px] text-muted">{n.state === "proposed" ? "제안" : "확인함"}</span>
                  {edit?.id === n.id ? (
                    <>
                      <button className="btn min-h-7 text-[11px]" disabled={!!busy || !edit.text.trim()} onClick={() => void decide(n.id, "edit", edit.text)}>
                        저장
                      </button>
                      <button className="btn min-h-7 text-[11px]" onClick={() => setEdit(null)}>
                        취소
                      </button>
                    </>
                  ) : (
                    <>
                      {n.state === "proposed" && (
                        <button className="btn min-h-7 text-[11px]" disabled={!!busy} onClick={() => void decide(n.id, "confirm")}>
                          확인
                        </button>
                      )}
                      <button className="btn min-h-7 text-[11px]" disabled={!!busy} onClick={() => setEdit({ id: n.id, text: n.text })}>
                        고치기
                      </button>
                      <button className="btn min-h-7 text-[11px]" disabled={!!busy} onClick={() => void decide(n.id, "reject")}>
                        빼기
                      </button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>
    </div>
  );
}
