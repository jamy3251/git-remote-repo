"use client";

import { useCallback, useEffect, useState } from "react";
import type { DuetCheckpoint, DuetErrand, DuetState } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { useDraft } from "@/lib/use-draft";
import { RepoPicker, useRepos, when } from "./repo-picker";

const STATE: Record<DuetErrand["state"], { label: string; tone: string }> = {
  planning: { label: "나누는 중", tone: "text-muted" },
  running: { label: "진행 중", tone: "text-accent" },
  waiting: { label: "확인 대기", tone: "text-warn" },
  done: { label: "끝남", tone: "text-ok" },
  stopped: { label: "멈춤", tone: "text-muted" },
};

const KIND: Record<DuetCheckpoint["kind"], string> = {
  plan: "계획 확인",
  danger: "위험한 동작",
  question: "질문",
  budget: "비용 상한",
  stuck: "막힘",
  review: "동의 대기",
  done: "끝남",
};

/** What stops an errand and asks; everything not on this list goes on by itself. */
const STOPS = [
  ["계획이 클 때", `작업 5개 이상, 파일을 바꾸는 작업 3개 이상, 추정 비용이 상한을 넘을 때 시작 전에 묻습니다.`],
  ["위험한 동작", "삭제·force push·배포·비밀값처럼 관제 AI가 스스로 답하지 않는 순간. 그 세션만 기다리고 다른 일은 계속합니다."],
  ["답 못 하는 질문", "관제 AI가 확신하지 못해 사람에게 넘긴 질문."],
  ["비용 상한", "정한 금액에 닿으면 새 작업을 시작하지 않고 묻습니다."],
  ["막힘", "자동 고치기를 3번 해도 실패하고 더 할 일이 없을 때."],
  ["동의 대기", "커밋은 언제나 사람의 동의로만. 결재함에 올라가면 알려 줍니다."],
] as const;

/**
 * 듀엣 · 맡겨 두기: hand over a goal of any size and leave. It splits and runs on the work board in auto
 * mode, and stops only at the moments above. While away, those moments come as alerts sent again until
 * seen; coming back shows what happened meanwhile.
 */
export function DuetView({ runner, onOpenInbox }: { runner: RunnerApi; onOpenInbox: () => void }) {
  const { settings, status, info } = runner;
  const { folders } = useRepos(runner);
  const [repo, setRepo] = useState("");
  const [goal, setGoal, clearGoal] = useDraft("duet:goal");
  const [budget, setBudget] = useState("");
  const [confirmPlan, setConfirmPlan] = useState(false);
  // null = follow whether a local model is running (on when it is); a person's choice sticks.
  const [localPick, setLocalPick] = useState<boolean | null>(null);
  const [state, setState] = useState<DuetState | null>(null);
  const [digest, setDigest] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [openLog, setOpenLog] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const load = useCallback(() => setTick((n) => n + 1), []);
  const cwd = repo || folders[0] || "";

  useEffect(() => {
    if (status !== "open" || info?.demo) return;
    let stale = false;
    let first = true;
    const read = () =>
      runnerFetch<DuetState>(settings, `/duet${first ? "?probe=1" : ""}`)
        .then((r) => {
          first = false;
          if (!stale) setState(r);
        })
        .catch((e: Error) => !stale && setErr(e.message));
    void read();
    const t = setInterval(read, 8000);
    return () => {
      stale = true;
      clearInterval(t);
    };
  }, [status, info?.demo, settings, tick]);

  async function act(key: string, path: string, body: unknown, after?: (r: unknown) => void) {
    setBusy(key);
    setErr(null);
    try {
      const r = await runnerFetch<unknown>(settings, path, { method: "POST", body: JSON.stringify(body) });
      after?.(r);
      load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  if (info?.demo) return <p className="card px-3 py-6 text-center text-sm text-muted">데모에서는 맡겨 두기를 쓸 수 없습니다.</p>;
  if (status !== "open") return <p className="card px-3 py-6 text-center text-sm text-muted">러너에 연결되면 표시됩니다</p>;

  const away = state?.away ?? null;
  const open = (state?.checkpoints ?? []).filter((c) => !c.resolvedAt && c.kind !== "done");
  const errands = [...(state?.errands ?? [])].reverse();
  const active = errands.filter((e) => e.state !== "done" && e.state !== "stopped");
  const usd = Number(budget);
  const local = state?.local ?? null;
  const localOnly = localPick ?? !!local;

  return (
    <div className="space-y-3">
      <section className={`card flex flex-wrap items-center gap-3 px-3 py-3 ${away ? "border-accent/50" : ""}`}>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{away ? `자리 비움 · ${when(away.since)}부터` : "자리에 있음"}</p>
          <p className="mt-0.5 text-xs leading-5 text-muted">
            {away
              ? "확인이 필요한 순간은 메신저로 가고, 확인할 때까지 남아 15분 뒤 한 번 더 옵니다. 나머지는 계속 진행합니다."
              : `진행 중 ${active.length}개 · 확인 대기 ${open.length}개. 자리를 비우면 확인이 필요한 순간만 알림으로 받습니다.`}
          </p>
        </div>
        <button
          className={`btn min-h-10 ${away ? "btn-primary" : ""}`}
          disabled={busy === "away"}
          onClick={() => void act("away", "/duet/away", { on: !away }, (r) => setDigest((r as { digest: string | null }).digest))}
        >
          {away ? "돌아왔어요" : "자리 비우기"}
        </button>
      </section>

      {digest && (
        <section className="card px-3 py-3">
          <div className="flex items-baseline gap-2">
            <h3 className="text-sm font-medium">비운 사이에</h3>
            <button className="ml-auto text-[11px] text-muted underline" onClick={() => setDigest(null)}>
              닫기
            </button>
          </div>
          <pre className="mt-2 whitespace-pre-wrap font-sans text-[13px] leading-6">{digest}</pre>
        </section>
      )}

      {open.length > 0 && (
        <section className="card border-warn/50">
          <header className="flex flex-wrap items-baseline gap-2 border-b border-border px-3 py-2.5">
            <h3 className="text-sm font-medium">
              확인할 것 <span className="text-muted">{open.length}</span>
            </h3>
            <span className="text-xs text-muted">멈춤 표시가 있는 것만 그 일을 세웁니다. 나머지는 기다리지 않고 진행합니다.</span>
          </header>
          <ul className="divide-y divide-border/70">
            {open.map((c) => (
              <li key={c.id} className="space-y-2 px-3 py-2.5">
                <div className="flex flex-wrap items-baseline gap-2 text-[13px]">
                  <span className={`text-[11px] ${c.kind === "danger" || c.kind === "budget" || c.kind === "stuck" ? "text-danger" : "text-warn"}`}>{KIND[c.kind]}</span>
                  {c.blocks && <span className="rounded border border-border px-1 text-[10px] text-muted">멈춤</span>}
                  <span className="min-w-0 flex-1 font-medium">{c.title}</span>
                  <span className="text-[11px] text-muted">
                    {c.project} · {when(c.at)}
                  </span>
                </div>
                {c.detail && <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded bg-surface-2 px-2 py-1.5 font-sans text-xs leading-5 text-muted">{c.detail}</pre>}
                <div className="flex flex-wrap items-center gap-2">
                  {c.kind === "plan" && (
                    <>
                      <button className="btn btn-primary min-h-8 text-xs" disabled={!!busy} onClick={() => void act(c.id, `/duet/checkpoints/${c.id}`, { action: "approve" })}>
                        이대로 진행
                      </button>
                      <button className="btn min-h-8 text-xs" disabled={!!busy} onClick={() => void act(c.id, `/duet/checkpoints/${c.id}`, { action: "reject" })}>
                        하지 않기
                      </button>
                    </>
                  )}
                  {c.kind === "budget" && (
                    <>
                      {[1, 3, 5].map((n) => (
                        <button key={n} className="btn min-h-8 text-xs" disabled={!!busy} onClick={() => void act(c.id, `/duet/checkpoints/${c.id}`, { action: "raise", usd: n })}>
                          ${n} 올리기
                        </button>
                      ))}
                      <button className="btn min-h-8 text-xs" disabled={!!busy} onClick={() => void act(c.id, `/duet/checkpoints/${c.id}`, { action: "reject" })}>
                        여기서 멈추기
                      </button>
                    </>
                  )}
                  {c.kind === "stuck" && (
                    <>
                      <button className="btn btn-primary min-h-8 text-xs" disabled={!!busy} onClick={() => void act(c.id, `/duet/checkpoints/${c.id}`, { action: "approve" })}>
                        다시 이어 가기
                      </button>
                      <button className="btn min-h-8 text-xs" disabled={!!busy} onClick={() => void act(c.id, `/duet/checkpoints/${c.id}`, { action: "reject" })}>
                        멈추기
                      </button>
                    </>
                  )}
                  {(c.kind === "danger" || c.kind === "question") && (
                    <>
                      <input
                        className="input min-h-8 min-w-0 flex-1 text-xs"
                        placeholder={c.kind === "danger" ? "보낼 답 (예: y, n, 2)" : "답을 쓰면 그 세션에 입력합니다"}
                        value={answers[c.id] ?? ""}
                        onChange={(e) => setAnswers((a) => ({ ...a, [c.id]: e.target.value }))}
                      />
                      <button
                        className="btn btn-primary min-h-8 text-xs"
                        disabled={!!busy || !(answers[c.id] ?? "").trim()}
                        onClick={() => void act(c.id, `/duet/checkpoints/${c.id}`, { action: "answer", text: answers[c.id] })}
                      >
                        보내기
                      </button>
                      <button className="btn min-h-8 text-xs" disabled={!!busy} onClick={() => void act(c.id, `/duet/checkpoints/${c.id}`, { action: "reject" })}>
                        거절(중단 키)
                      </button>
                    </>
                  )}
                  {c.kind === "review" && (
                    <button className="btn btn-primary min-h-8 text-xs" onClick={onOpenInbox}>
                      결재함에서 보기
                    </button>
                  )}
                  <button className="ml-auto text-[11px] text-muted underline" disabled={!!busy} onClick={() => void act(c.id, `/duet/checkpoints/${c.id}`, { action: "dismiss" })}>
                    넘기기
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="card space-y-2.5 px-3 py-3">
        <label className="block text-xs text-muted" htmlFor="duet-goal">
          맡길 일: 크든 작든 한 문장이면 됩니다
        </label>
        <textarea
          id="duet-goal"
          className="input min-h-20 w-full text-sm leading-6"
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          placeholder="예) 설정 화면에 다크 모드 켜기를 넣고 테스트까지. / 오늘 밤에 결제 모듈 리팩터링, 공개 API는 바꾸지 말 것"
        />
        <div className="flex flex-wrap items-center gap-2">
          <RepoPicker id="duet-repo" value={cwd} onChange={setRepo} folders={folders} />
          <label className="flex items-center gap-1.5 text-xs text-muted">
            비용 상한 $
            <input className="input min-h-10 w-20 text-xs" inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value.replace(/[^0-9.]/g, ""))} placeholder="없음" />
          </label>
          <label className="flex items-center gap-1.5 text-xs text-muted" title={local ? `${local.model} · ${local.endpoint}` : "Ollama가 켜져 있지 않습니다"}>
            <input type="checkbox" checked={localOnly && !!local} disabled={!local} onChange={(e) => setLocalPick(e.target.checked)} />
            이 PC 모델로만(무료)
          </label>
          <label className="flex items-center gap-1.5 text-xs text-muted">
            <input type="checkbox" checked={confirmPlan} onChange={(e) => setConfirmPlan(e.target.checked)} />
            작아도 시작 전에 계획 보기
          </label>
          <button
            className="btn btn-primary min-h-10"
            disabled={!!busy || !goal.trim() || !cwd}
            onClick={() =>
              void act("start", "/duet/start", { root: cwd, goal, budgetUsd: usd > 0 ? usd : undefined, confirmPlan, localOnly: localOnly && !!local }, () => {
                clearGoal();
              })
            }
          >
            {busy === "start" ? "맡기는 중…" : "맡기기"}
          </button>
        </div>
        <p className="text-[11px] leading-5 text-muted">
          {local
            ? localOnly
              ? `나누기·판단·코딩 모두 이 PC의 ${local.model}이 합니다. API 요금과 구독 사용량이 나가지 않습니다. 대신 느리고, 큰 일에는 약합니다.`
              : `이 PC 모델(${local.model})이 켜져 있습니다. 끄면 Claude·Codex 구독 또는 API로 돌립니다.`
            : "이 PC 모델이 없어 Claude·Codex로 돌립니다. Ollama를 켜고 모델을 받으면 무료로 돌릴 수 있습니다."}
        </p>
        {err && <p className="text-xs text-danger">{err}</p>}
        <details className="text-xs text-muted">
          <summary className="cursor-pointer">언제 멈춰서 묻나요</summary>
          <dl className="mt-2 grid gap-x-4 gap-y-1.5 sm:grid-cols-[8rem_1fr]">
            {STOPS.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-foreground">{k}</dt>
                <dd className="leading-5">{v}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 leading-5">이 밖의 일은 기다리지 않습니다. 작업으로 나누고, 차례가 오면 시작하고, 검토에서 걸리면 고치기를 다시 맡기는 일은 작업반이 자동으로 합니다.</p>
        </details>
      </section>

      {errands.length > 0 && (
        <section className="card">
          <header className="border-b border-border px-3 py-2.5">
            <h3 className="text-sm font-medium">맡긴 일</h3>
          </header>
          <ul className="divide-y divide-border/70">
            {errands.map((e) => {
              const pct = e.tasks.total ? Math.round((e.tasks.done / e.tasks.total) * 100) : 0;
              return (
                <li key={e.id} className="px-3 py-2.5">
                  <div className="flex flex-wrap items-baseline gap-2 text-[13px]">
                    <span className={`w-16 shrink-0 text-[11px] ${STATE[e.state].tone}`}>{STATE[e.state].label}</span>
                    <span className="min-w-0 flex-1">
                      {e.goal.length > 140 ? `${e.goal.slice(0, 140)}…` : e.goal}
                      {e.localOnly && <span className="ml-1.5 rounded border border-border px-1 text-[10px] text-muted">이 PC 모델</span>}
                    </span>
                    <span className="text-[11px] tabular-nums text-muted">
                      {e.project} · {e.tasks.done}/{e.tasks.total} · ${e.spentUsd.toFixed(2)}
                      {e.budgetUsd ? ` / $${e.budgetUsd}` : ""}
                    </span>
                  </div>
                  <div className="mt-1.5 flex items-center gap-2 pl-[4.5rem]">
                    <div className="h-1 flex-1 overflow-hidden rounded bg-surface-2" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="진행">
                      <div className={`h-full rounded ${e.state === "waiting" ? "bg-warn" : "bg-accent"}`} style={{ width: `${pct}%` }} />
                    </div>
                    <button className="text-[11px] text-muted underline" onClick={() => setOpenLog(openLog === e.id ? null : e.id)}>
                      {openLog === e.id ? "기록 접기" : "기록"}
                    </button>
                    {(e.state === "running" || e.state === "waiting" || e.state === "planning") && (
                      <button className="text-[11px] text-danger underline" disabled={!!busy} onClick={() => void act(e.id, `/duet/errands/${e.id}/stop`, {})}>
                        멈추기
                      </button>
                    )}
                    {(e.state === "done" || e.state === "stopped") &&
                      (e.reportId ? (
                        <span className="text-[11px] text-muted">보고서 만듦 · 결재함에서 동의</span>
                      ) : (
                        <button
                          className="text-[11px] text-accent underline"
                          disabled={!!busy}
                          title="남은 변경을 총괄 AI가 저장소 전체와 대조해 보고서로 씁니다. 동의를 받아야 커밋됩니다"
                          onClick={() => void act(`report-${e.id}`, `/duet/errands/${e.id}/report`, {})}
                        >
                          {busy === `report-${e.id}` ? "보고서 쓰는 중…" : "변경 보고서 만들기"}
                        </button>
                      ))}
                  </div>
                  {openLog === e.id && (
                    <ol className="mt-2 space-y-0.5 pl-[4.5rem] text-xs text-muted">
                      {[...e.log].reverse().map((l, i) => (
                        <li key={i}>
                          <span className="tabular-nums">{when(l.at)}</span> {l.text}
                        </li>
                      ))}
                    </ol>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
