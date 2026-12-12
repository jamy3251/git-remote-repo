"use client";

import { useCallback, useEffect, useState } from "react";
import type { AlertRecord, InboxItem, ScoreRow } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { when } from "./repo-picker";

const LANE: Record<InboxItem["lane"], { title: string; hint: string }> = {
  fix: { title: "고칠 것", hint: "반대가 있거나, 보고서를 만든 뒤 파일이 바뀌었습니다." },
  commit: { title: "커밋만 남은 것", hint: "동의를 다 받았습니다. 보고서를 열어 검토한 그대로 커밋하세요." },
  look: { title: "열어서 볼 것", hint: "위험하거나, 보호 경로를 건드렸거나, 크기가 큽니다. 하나씩 읽어야 합니다." },
  quick: { title: "한꺼번에 동의해도 되는 것", hint: "파일 5개 이하·120줄 이하, 위험 낮음, 막는 지적 없음, 보호 경로 없음. 고르고 한 번에 동의합니다." },
};

/**
 * 아침 결재함: what the AIs left overnight, sorted by what it needs from a person. Small, safe changes
 * are agreed together; the rest are opened one by one. Nothing lands without a person. Next to it, the
 * alerts that must be seen and each author's record.
 */
export function InboxView({ runner, onOpenReports }: { runner: RunnerApi; onOpenReports: () => void }) {
  const { settings, status, info } = runner;
  const [items, setItems] = useState<InboxItem[] | null>(null);
  const [alerts, setAlerts] = useState<AlertRecord[]>([]);
  const [rows, setRows] = useState<ScoreRow[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const [tick, setTick] = useState(0);
  const load = useCallback(() => setTick((n) => n + 1), []);
  useEffect(() => {
    if (status !== "open" || info?.demo) return;
    let stale = false;
    const read = () =>
      Promise.all([runnerFetch<{ items: InboxItem[]; alerts: AlertRecord[] }>(settings, "/inbox"), runnerFetch<{ rows: ScoreRow[] }>(settings, "/scorecard")])
        .then(([a, b]) => {
          if (stale) return;
          setItems(a.items);
          setAlerts(a.alerts);
          setRows(b.rows);
          setPicked((p) => new Set([...p].filter((k) => a.items.some((i) => i.lane === "quick" && key(i) === k))));
        })
        .catch((e: Error) => !stale && setErr(e.message));
    void read();
    const t = setInterval(read, 20_000);
    return () => {
      stale = true;
      clearInterval(t);
    };
  }, [status, info?.demo, settings, tick]);

  async function approve() {
    setBusy("approve");
    setErr(null);
    setMsg(null);
    try {
      const list = (items ?? []).filter((i) => picked.has(key(i))).map((i) => ({ root: i.root, id: i.report.id }));
      const r = await runnerFetch<{ done: string[]; skipped: Array<{ id: string; why: string }>; items: InboxItem[] }>(settings, "/inbox/approve", { method: "POST", body: JSON.stringify({ items: list }) });
      setItems(r.items);
      setPicked(new Set());
      setMsg(`${r.done.length}개 동의했습니다${r.skipped.length ? `. ${r.skipped.length}개는 건너뜀: ${r.skipped.map((s) => `${s.id}(${s.why})`).join(", ")}` : ""}`);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function ack(id: string) {
    try {
      await runnerFetch(settings, "/alerts/ack", { method: "POST", body: JSON.stringify({ id }) });
      load();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  if (info?.demo) return <p className="card px-3 py-6 text-center text-sm text-muted">데모에서는 결재함을 쓸 수 없습니다.</p>;
  if (status !== "open") return <p className="card px-3 py-6 text-center text-sm text-muted">러너에 연결되면 표시됩니다</p>;

  const quick = (items ?? []).filter((i) => i.lane === "quick");
  return (
    <div className="space-y-3">
      {alerts.length > 0 && (
        <section className="card border-danger/40">
          <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5">
            <h2 className="text-sm font-medium">확인 안 한 알림</h2>
            <span className="text-xs text-muted">확인할 때까지 여기 남고, 급한 것은 15분 뒤 한 번 더 보냅니다.</span>
            <button className="btn ml-auto min-h-8 text-xs" onClick={() => void ack("all")}>
              모두 확인
            </button>
          </header>
          <ul className="divide-y divide-border/70">
            {alerts.map((a) => (
              <li key={a.id} className="flex flex-wrap items-baseline gap-2 px-3 py-2 text-[13px]">
                <span className={`w-10 shrink-0 text-[11px] ${a.level === "high" ? "text-danger" : "text-warn"}`}>{a.level === "high" ? "급함" : "알림"}</span>
                <span className="min-w-0 flex-1">{a.text}</span>
                <span className="text-[11px] text-muted">
                  {when(a.at)} ·{" "}
                  {a.sends.length === 0 ? <span className="text-warn">메신저 없음(여기서만 보임)</span> : a.sends.map((s) => (s.ok ? `${s.channel} 보냄` : `${s.channel} 실패`)).join(", ")}
                  {a.resent ? " · 다시 보냄" : ""}
                </span>
                <button className="text-[11px] text-accent underline" onClick={() => void ack(a.id)}>
                  확인
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="card">
        <header className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-3 py-2.5">
          <h2 className="text-sm font-medium">결재함</h2>
          <span className="text-xs text-muted">AI가 남긴 변경을 사람이 할 일 순서로. 사람이 동의하지 않은 것은 들어가지 않습니다.</span>
        </header>
        {items === null && <p className="px-3 py-4 text-xs text-muted">{err ?? "읽는 중…"}</p>}
        {items?.length === 0 && <p className="px-3 py-4 text-xs text-muted">비었습니다. 기다리는 변경이 없습니다.</p>}
        {(["fix", "commit", "look", "quick"] as const).map((lane) => {
          const list = (items ?? []).filter((i) => i.lane === lane);
          if (!list.length) return null;
          return (
            <div key={lane} className="border-b border-border last:border-b-0">
              <div className="flex flex-wrap items-baseline gap-2 px-3 pt-2.5">
                <h3 className="text-xs font-medium">
                  {LANE[lane].title} <span className="text-muted">{list.length}</span>
                </h3>
                <span className="text-[11px] text-muted">{LANE[lane].hint}</span>
              </div>
              <ul className="pb-1.5">
                {list.map((i) => (
                  <li key={key(i)} className="flex items-baseline gap-2 px-3 py-1.5 text-[13px]">
                    {lane === "quick" && (
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={picked.has(key(i))}
                        onChange={(e) => {
                          const n = new Set(picked);
                          if (e.target.checked) n.add(key(i));
                          else n.delete(key(i));
                          setPicked(n);
                        }}
                        aria-label={`${i.report.title} 고르기`}
                      />
                    )}
                    <span className="w-20 shrink-0 truncate text-[11px] text-muted" title={i.root}>
                      {i.project}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{i.report.title}</span>
                      <span className="block text-[11px] text-muted">
                        {i.report.author}
                        {i.report.owner ? ` · 책임자 ${i.report.owner}` : ""} · {i.reason}
                        {i.reviewers?.length ? <span className="text-foreground"> · 추천 검토자 {i.reviewers.join(", ")}</span> : null}
                      </span>
                    </span>
                    <button className="shrink-0 text-[11px] text-accent underline" onClick={onOpenReports}>
                      열기
                    </button>
                  </li>
                ))}
              </ul>
              {lane === "quick" && (
                <div className="flex flex-wrap items-center gap-2 px-3 pb-2.5">
                  <button className="text-[11px] text-muted underline" onClick={() => setPicked(picked.size === quick.length ? new Set() : new Set(quick.map(key)))}>
                    {picked.size === quick.length ? "모두 풀기" : "모두 고르기"}
                  </button>
                  <button className="btn btn-primary ml-auto min-h-9 text-xs" disabled={busy !== null || picked.size === 0} onClick={() => void approve()}>
                    {busy === "approve" ? "동의하는 중…" : `고른 ${picked.size}개 동의`}
                  </button>
                </div>
              )}
            </div>
          );
        })}
        {(msg || err) && <p className={`px-3 py-2 text-xs ${err ? "text-danger" : "text-ok"}`}>{err ?? msg}</p>}
      </section>

      <section className="card">
        <header className="border-b border-border px-3 py-2.5">
          <h2 className="text-sm font-medium">성적표</h2>
          <p className="mt-0.5 text-xs text-muted">작성자(AI·사람)마다 변경이 어떻게 받아들여졌는지. 어느 AI에 무엇을 얼마나 맡길지 정하는 근거입니다.</p>
        </header>
        {rows.length === 0 ? (
          <p className="px-3 py-3 text-xs text-muted">아직 보고서가 없습니다.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-xs">
              <thead className="text-muted">
                <tr className="border-b border-border">
                  <th className="px-3 py-1.5 text-left font-normal">작성자</th>
                  <th className="px-2 text-right font-normal">보고서</th>
                  <th className="px-2 text-right font-normal">첫 번에 동의</th>
                  <th className="px-2 text-right font-normal">반대</th>
                  <th className="px-2 text-right font-normal">다시 만듦</th>
                  <th className="px-2 text-right font-normal">커밋</th>
                  <th className="px-2 text-right font-normal">되돌려짐</th>
                  <th className="px-3 text-right font-normal">커밋까지</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const decided = r.approvedFirstTime + r.rejected;
                  return (
                    <tr key={r.author} className="border-b border-border/60 last:border-b-0">
                      <td className="px-3 py-1.5">
                        {r.author} <span className="text-muted">{r.kind === "ai" ? "AI" : "사람"}</span>
                      </td>
                      <td className="px-2 text-right">{r.reports}</td>
                      <td className="px-2 text-right">
                        {r.approvedFirstTime}
                        {decided > 0 && <span className="text-muted"> ({Math.round((r.approvedFirstTime / decided) * 100)}%)</span>}
                      </td>
                      <td className={`px-2 text-right ${r.rejected ? "text-warn" : ""}`}>{r.rejected}</td>
                      <td className="px-2 text-right">{r.rebuilt}</td>
                      <td className="px-2 text-right">{r.committed}</td>
                      <td className={`px-2 text-right ${r.reverted ? "text-danger" : ""}`}>{r.reverted}</td>
                      <td className="px-3 text-right text-muted">{r.medianToCommitMin === null ? "-" : r.medianToCommitMin < 60 ? `${r.medianToCommitMin}분` : `${Math.round(r.medianToCommitMin / 60)}시간`}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

const key = (i: InboxItem) => `${i.root}#${i.report.id}`;
