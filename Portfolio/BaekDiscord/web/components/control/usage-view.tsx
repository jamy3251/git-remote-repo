"use client";

import { useCallback, useEffect, useState } from "react";
import type { UsageReport } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { when } from "./repo-picker";

const LEVEL = { high: "text-danger", mid: "text-warn", low: "text-muted" } as const;
const usd = (n: number) => (n >= 100 ? `$${n.toFixed(0)}` : `$${n.toFixed(2)}`);
const tok = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(0)}K` : String(n));
const DAYS = ["일", "월", "화", "수", "목", "금", "토"];

/**
 * 토큰·사용량: every Claude Code and Codex conversation on this PC (not only DevHub's), against the plan's
 * limits the person calibrated once from the app's percentage. Amounts are API list-price equivalents.
 */
export function UsageView({ runner }: { runner: RunnerApi }) {
  const { settings, status, info } = runner;
  const open = status === "open";
  const [u, setU] = useState<UsageReport | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [weekPct, setWeekPct] = useState("");
  const [winPct, setWinPct] = useState("");
  const [table, setTable] = useState(false);
  const [projBudget, setProjBudget] = useState<{ root: string; v: string } | null>(null);

  const load = useCallback(() => runnerFetch<{ usage: UsageReport }>(settings, "/usage").then((r) => setU(r.usage)), [settings]);
  useEffect(() => {
    if (!open || info?.demo) return;
    let stale = false;
    const read = () => load().then(() => !stale && setErr(null)).catch((e: Error) => !stale && setErr(e.message));
    void read();
    const t = setInterval(read, 30_000);
    return () => {
      stale = true;
      clearInterval(t);
    };
  }, [open, info?.demo, load]);

  async function post(key: string, route: string, body: Record<string, unknown> = {}) {
    setBusy(key);
    setErr(null);
    try {
      const r = await runnerFetch<{ usage: UsageReport }>(settings, route, { method: "POST", body: JSON.stringify(body) });
      setU(r.usage);
      return true;
    } catch (e) {
      setErr((e as Error).message);
      return false;
    } finally {
      setBusy(null);
    }
  }

  if (info?.demo) return <p className="card px-3 py-6 text-center text-sm text-muted">데모에서는 사용량을 볼 수 없습니다.</p>;
  if (!open) return <p className="card px-3 py-6 text-center text-sm text-muted">러너에 연결되면 표시됩니다</p>;
  if (!u) return <p className="card px-3 py-6 text-center text-sm text-muted">{err ?? "이 PC의 대화 기록을 읽는 중… (처음엔 20초쯤)"}</p>;

  const lim = u.limits;
  const max = Math.max(...u.days.map((d) => d.costUsd), 0.01);
  const today = u.days[u.days.length - 1]?.day;

  return (
    <div className="space-y-3">
      <section className="card">
        <header className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-3 py-2.5">
          <h2 className="text-sm font-medium">토큰·사용량</h2>
          {lim.saver && <span className="badge border-warn/60 text-warn">절약 모드</span>}
          <span className="text-xs text-muted">이 PC의 모든 Claude Code·Codex 대화. 금액은 API 정가 환산입니다(구독이면 청구액이 아니라 쓰임의 크기).</span>
        </header>
        <div className="grid grid-cols-2 gap-px border-b border-border bg-border sm:grid-cols-4">
          <Meter label="5시간 창" used={u.window.costUsd} pct={u.window.percent} />
          <Meter label={`주간${u.week.resetsAt ? ` · ${DAYS[new Date(u.week.resetsAt).getDay()]} ${new Date(u.week.resetsAt).getHours()}시 초기화` : " · 최근 7일"}`} used={u.week.costUsd} pct={u.week.percent} sub={u.week.projectedPercent !== null ? `이 속도면 ${u.week.projectedPercent}%` : undefined} />
          <Meter label="오늘" used={u.today.costUsd} pct={null} sub={`${tok(u.today.inputTokens + u.today.outputTokens + u.today.cacheReadTokens + u.today.cacheWriteTokens)} 토큰`} />
          <Meter label="이번 달" used={u.month.costUsd} pct={null} sub={`캐시 읽기 ${Math.round(u.cacheRatio * 100)}%`} />
        </div>

        {u.tips.length > 0 && (
          <ul className="divide-y divide-border/70 border-b border-border">
            {u.tips.map((t, i) => (
              <li key={i} className="flex items-baseline gap-2 px-3 py-2 text-[13px]">
                <span className={`w-10 shrink-0 text-[11px] ${LEVEL[t.level]}`}>{t.level === "high" ? "급함" : t.level === "mid" ? "주의" : "제안"}</span>
                <span className="min-w-0 flex-1">{t.text}</span>
              </li>
            ))}
          </ul>
        )}

        <div className="px-3 py-2.5">
          <div className="mb-1.5 flex items-center gap-2">
            <h3 className="text-xs font-medium">최근 14일</h3>
            <button className="ml-auto text-[11px] text-accent underline" onClick={() => setTable((v) => !v)}>
              {table ? "막대로 보기" : "숫자로 보기"}
            </button>
          </div>
          {table ? (
            <table className="w-full text-xs">
              <thead className="text-muted">
                <tr>
                  <th className="py-1 text-left font-normal">날짜</th>
                  <th className="text-right font-normal">금액</th>
                  <th className="text-right font-normal">토큰</th>
                  <th className="text-right font-normal">응답 수</th>
                </tr>
              </thead>
              <tbody>
                {[...u.days].reverse().map((d) => (
                  <tr key={d.day} className="border-t border-border/60">
                    <td className="py-1">{d.day.slice(5)}</td>
                    <td className="text-right">{usd(d.costUsd)}</td>
                    <td className="text-right">{tok(d.inputTokens + d.outputTokens + d.cacheReadTokens + d.cacheWriteTokens)}</td>
                    <td className="text-right">{d.messages}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="flex h-28 items-end gap-[2px]" role="img" aria-label={`최근 14일 하루 금액, 최대 ${usd(max)}`}>
              {u.days.map((d) => (
                <div key={d.day} className="group relative flex h-full flex-1 flex-col justify-end">
                  <div className={`rounded-t-[4px] ${d.day === today ? "bg-accent" : "bg-accent/60"} group-hover:bg-accent`} style={{ height: `${Math.max(d.costUsd > 0 ? 2 : 0, (d.costUsd / max) * 100)}%` }} />
                  <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 whitespace-nowrap rounded border border-border bg-surface px-2 py-1 text-[11px] shadow group-hover:block">
                    {d.day.slice(5)} · {usd(d.costUsd)} · {tok(d.inputTokens + d.outputTokens + d.cacheReadTokens + d.cacheWriteTokens)} 토큰
                  </div>
                </div>
              ))}
            </div>
          )}
          {!table && (
            <div className="mt-1 flex justify-between text-[10px] text-muted">
              <span>{u.days[0]?.day.slice(5)}</span>
              <span>최대 {usd(max)}</span>
              <span>오늘</span>
            </div>
          )}
        </div>
      </section>

      <section className="card">
        <header className="border-b border-border px-3 py-2.5">
          <h2 className="text-sm font-medium">한도 맞추기</h2>
          <p className="mt-0.5 text-xs text-muted">Claude 앱 설정의 사용량 %를 그대로 넣으면, 지금까지 쓴 양으로 한도를 계산합니다. 하루에 한 번쯤 다시 넣으면 정확해집니다.</p>
        </header>
        <div className="space-y-2 px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-muted">주간</span>
            <input className="input min-h-9 w-16 text-sm" inputMode="decimal" value={weekPct} onChange={(e) => setWeekPct(e.target.value)} placeholder="87" />
            <span className="text-muted">%</span>
            <span className="ml-2 text-muted">5시간</span>
            <input className="input min-h-9 w-16 text-sm" inputMode="decimal" value={winPct} onChange={(e) => setWinPct(e.target.value)} placeholder="40" />
            <span className="text-muted">%</span>
            <button
              className="btn btn-primary min-h-9 text-xs"
              disabled={busy !== null || (!weekPct.trim() && !winPct.trim())}
              onClick={() => void post("cal", "/usage/calibrate", { weekPercent: weekPct.trim() ? Number(weekPct) : null, windowPercent: winPct.trim() ? Number(winPct) : null }).then((ok) => ok && (setWeekPct(""), setWinPct("")))}
            >
              {busy === "cal" ? "계산 중…" : "맞추기"}
            </button>
          </div>
          <p className="text-[11px] text-muted">
            지금 한도: 주간 {lim.weekUsd !== null ? usd(lim.weekUsd) : "없음"} · 5시간 {lim.windowUsd !== null ? usd(lim.windowUsd) : "없음"}
          </p>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-muted">주간 초기화</span>
            <select className="input min-h-9 text-sm" value={lim.weekResetDay ?? ""} onChange={(e) => void post("reset", "/usage/limits", { weekResetDay: e.target.value === "" ? null : Number(e.target.value) })}>
              <option value="">최근 7일</option>
              {DAYS.map((d, i) => (
                <option key={d} value={i}>
                  {d}요일
                </option>
              ))}
            </select>
            <select className="input min-h-9 text-sm" value={lim.weekResetHour} onChange={(e) => void post("reset", "/usage/limits", { weekResetHour: Number(e.target.value) })} disabled={lim.weekResetDay === null}>
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>
                  {h}시
                </option>
              ))}
            </select>
          </div>
          <label className="flex items-start gap-2 text-xs">
            <input type="checkbox" className="mt-0.5" checked={lim.freezeAtLimit} onChange={(e) => void post("f", "/usage/limits", { freezeAtLimit: e.target.checked })} />
            <span>주간 한도에 닿으면 전체 멈춤(새 작업 시작과 자율 응답을 멈춤)</span>
          </label>
          <label className="flex items-start gap-2 text-xs">
            <input type="checkbox" className="mt-0.5" checked={lim.saver} onChange={(e) => void post("s", "/usage/limits", { saver: e.target.checked })} />
            <span>절약 모드: 러너 자신의 AI 글쓰기(보고서 설명·회의록·안내 페이지·지식 답)를 규칙으로 바꿔 토큰을 쓰지 않음</span>
          </label>
          {err && <p className="text-xs text-danger">{err}</p>}
        </div>
      </section>

      <section className="card">
        <header className="border-b border-border px-3 py-2.5">
          <h2 className="text-sm font-medium">프로젝트별</h2>
        </header>
        <ul className="divide-y divide-border/70">
          {u.byProject.length === 0 && <li className="px-3 py-3 text-xs text-muted">아직 없습니다.</li>}
          {u.byProject.slice(0, 12).map((p) => {
            const share = u.month.costUsd ? p.month.costUsd / u.month.costUsd : 0;
            return (
              <li key={p.root} className="px-3 py-2 text-[13px]">
                <div className="flex items-baseline gap-2">
                  <span className="min-w-0 flex-1 truncate" title={p.root}>
                    {p.name}
                  </span>
                  <span className="text-xs text-muted">이번 주 {usd(p.week.costUsd)}</span>
                  <span className={`w-20 text-right text-xs ${p.budgetUsd && p.month.costUsd >= p.budgetUsd ? "text-danger" : ""}`}>
                    {usd(p.month.costUsd)}
                    {p.budgetUsd ? ` / ${usd(p.budgetUsd)}` : ""}
                  </span>
                </div>
                <div className="mt-1 flex items-center gap-2">
                  <div className="h-1 flex-1 rounded-full bg-border">
                    <div className="h-1 rounded-full bg-accent/70" style={{ width: `${Math.round(share * 100)}%` }} />
                  </div>
                  {projBudget?.root === p.root ? (
                    <span className="flex items-center gap-1">
                      <input className="input h-7 w-16 text-xs" inputMode="decimal" autoFocus value={projBudget.v} onChange={(e) => setProjBudget({ root: p.root, v: e.target.value })} placeholder="$/월" />
                      <button
                        className="text-[11px] text-accent underline"
                        onClick={() => {
                          const next = { ...lim.projectMonthUsd };
                          if (projBudget.v.trim()) next[p.root] = Number(projBudget.v);
                          else delete next[p.root];
                          void post("pb", "/usage/limits", { projectMonthUsd: next }).then(() => setProjBudget(null));
                        }}
                      >
                        저장
                      </button>
                    </span>
                  ) : (
                    <button className="text-[11px] text-muted underline" onClick={() => setProjBudget({ root: p.root, v: p.budgetUsd ? String(p.budgetUsd) : "" })}>
                      월 예산
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      <div className="grid gap-3 md:grid-cols-2">
        <section className="card">
          <header className="border-b border-border px-3 py-2.5">
            <h2 className="text-sm font-medium">모델별 (이번 주)</h2>
          </header>
          <ul className="divide-y divide-border/70 text-[13px]">
            {u.byModel.map((m) => (
              <li key={m.model} className="flex items-baseline gap-2 px-3 py-1.5">
                <span className="min-w-0 flex-1 truncate font-mono text-xs">{m.model}</span>
                <span className="text-xs text-muted">{tok(m.inputTokens + m.outputTokens + m.cacheReadTokens + m.cacheWriteTokens)}</span>
                <span className="w-16 text-right text-xs">{usd(m.costUsd)}</span>
              </li>
            ))}
            {u.bySource.find((s) => s.source === "devhub") && (
              <li className="flex items-baseline gap-2 px-3 py-1.5 text-xs text-muted">
                <span className="flex-1">DevHub 판단 엔진(러너 시작 뒤)</span>
                <span>{tok((u.bySource.find((s) => s.source === "devhub")?.week.inputTokens ?? 0) + (u.bySource.find((s) => s.source === "devhub")?.week.outputTokens ?? 0))}</span>
              </li>
            )}
          </ul>
        </section>
        <section className="card">
          <header className="border-b border-border px-3 py-2.5">
            <h2 className="text-sm font-medium">큰 대화 (이번 주)</h2>
          </header>
          <ul className="divide-y divide-border/70 text-[13px]">
            {u.topSessions.slice(0, 6).map((s) => (
              <li key={s.id} className="flex items-baseline gap-2 px-3 py-1.5">
                <span className="min-w-0 flex-1 truncate">{s.project}</span>
                <span className="text-[11px] text-muted">{when(s.lastAt)}</span>
                <span className="w-16 text-right text-xs">{usd(s.costUsd)}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
      <Strengths runner={runner} />
      <p className="px-1 text-[11px] text-muted">
        대화 기록 {u.scannedFiles}개를 읽었습니다 · {when(u.at)}
        <button className="ml-2 text-accent underline" disabled={busy !== null} onClick={() => void post("scan", "/usage/scan")}>
          {busy === "scan" ? "읽는 중…" : "지금 다시 읽기"}
        </button>
      </p>
    </div>
  );
}

function Meter({ label, used, pct, sub }: { label: string; used: number; pct: number | null; sub?: string }) {
  const tone = pct === null ? "" : pct >= 90 ? "text-danger" : pct >= 75 ? "text-warn" : "";
  return (
    <div className="bg-surface px-3 py-2.5">
      <div className="text-[11px] text-muted">{label}</div>
      <div className={`text-base font-medium ${tone}`}>{pct !== null ? `${pct}%` : usd(used)}</div>
      {pct !== null && (
        <div className="mt-1 h-1 rounded-full bg-border">
          <div className={`h-1 rounded-full ${pct >= 90 ? "bg-danger" : pct >= 75 ? "bg-warn" : "bg-accent"}`} style={{ width: `${Math.min(100, pct)}%` }} />
        </div>
      )}
      <div className="mt-0.5 text-[11px] text-muted">{pct !== null ? `${usd(used)}${sub ? ` · ${sub}` : ""}` : sub}</div>
    </div>
  );
}

const KIND_LABEL: Record<string, string> = { design: "설계", debug: "디버그", code: "코드", test: "시험", review: "리뷰", research: "조사", docs: "문서", small: "작은 수정" };
const DEPTH_LABEL: Record<string, string> = { deep: "깊게", normal: "보통", light: "가볍게" };

/**
 * What "알맞은 모델 고르기" learned on this PC (runner/src/modelpick.ts): per kind of work, how each AI at each
 * depth ended. A row counts only work started with that button, and it decides only after 3 tries each.
 */
function Strengths({ runner }: { runner: RunnerApi }) {
  const [rows, setRows] = useState<Array<{ agent: string; depth: string; kind: string; done: number; failed: number }> | null>(null);
  useEffect(() => {
    let stale = false;
    runnerFetch<{ rows: NonNullable<typeof rows> }>(runner.settings, "/strengths")
      .then((r) => !stale && setRows(r.rows))
      .catch(() => !stale && setRows([]));
    return () => {
      stale = true;
    };
  }, [runner.settings]);
  if (!rows) return null;
  const kinds = [...new Set(rows.map((r) => r.kind))];
  return (
    <section className="card">
      <header className="border-b border-border px-3 py-2.5">
        <h3 className="text-sm font-medium">모델 강점</h3>
        <p className="mt-0.5 text-xs text-muted">새 작업의 &lsquo;알맞은 모델 고르기&rsquo;로 시작한 일이 어떻게 끝났는지입니다. 같은 종류의 일에서 3번 이상 해 보고 성공률이 20%p 넘게 앞선 AI를 고릅니다.</p>
      </header>
      {rows.length === 0 ? (
        <p className="px-3 py-3 text-xs text-muted">아직 기록이 없습니다. 새 작업에서 &lsquo;알맞은 모델 고르기&rsquo;로 시작하면 쌓입니다.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead className="text-left text-[11px] text-muted">
              <tr>
                <th className="px-3 py-1.5 font-normal">일</th>
                <th className="px-3 py-1.5 font-normal">AI · 깊이</th>
                <th className="px-3 py-1.5 text-right font-normal">끝냄</th>
                <th className="px-3 py-1.5 text-right font-normal">실패</th>
                <th className="px-3 py-1.5 text-right font-normal">성공률</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/70">
              {kinds.flatMap((k) =>
                rows
                  .filter((r) => r.kind === k)
                  .sort((a, b) => b.done + b.failed - (a.done + a.failed))
                  .map((r, i) => {
                    const n = r.done + r.failed;
                    return (
                      <tr key={`${r.kind}:${r.agent}:${r.depth}`}>
                        <td className="px-3 py-1.5">{i === 0 ? (KIND_LABEL[k] ?? k) : ""}</td>
                        <td className="px-3 py-1.5">
                          {r.agent === "claude" ? "Claude Code" : "Codex"} · {DEPTH_LABEL[r.depth] ?? r.depth}
                        </td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{r.done}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{r.failed}</td>
                        <td className={`px-3 py-1.5 text-right tabular-nums ${n < 3 ? "text-muted" : ""}`}>{n ? `${Math.round((r.done / n) * 100)}%` : "-"}{n < 3 ? " (적음)" : ""}</td>
                      </tr>
                    );
                  }),
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
