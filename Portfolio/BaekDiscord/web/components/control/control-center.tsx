"use client";

import { useCallback, useEffect, useState } from "react";
import type { ControlOverview, GovernancePolicyInfo, PatrolNote, PlaybookInput, RadarItem } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { RepoPicker, useRepos, when } from "./repo-picker";
import { AsksPanel } from "./asks-panel";

const LEVEL = { high: "text-danger", mid: "text-warn", low: "text-muted" } as const;

/**
 * 총괄 통제: everything that needs a person across all projects in one list, the switches that hold every
 * AI still (freeze, emergency stop, a daily cost limit), each project's rules for landing changes, the
 * friction radar and the digest.
 */
export function ControlCenter({ runner, onPlaybook, onTask, onReports, onGo }: { runner: RunnerApi; onPlaybook: (d: PlaybookInput) => void; onTask: (prompt: string, cwd: string) => void; onReports: () => void; onGo?: (section: "usage" | "knowledge" | "minutes") => void }) {
  const { settings, status, info } = runner;
  const open = status === "open";
  const [o, setO] = useState<ControlOverview | null>(null);
  const [digest, setDigest] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [budget, setBudget] = useState("");
  const [armStop, setArmStop] = useState(false);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    if (!open || info?.demo) return;
    let stale = false;
    const read = () =>
      runnerFetch<{ overview: ControlOverview; digest: string }>(settings, "/control")
        .then((r) => {
          if (stale) return;
          setO(r.overview);
          setDigest(r.digest);
          setErr(null);
        })
        .catch((e: Error) => !stale && setErr(e.message));
    void read();
    const t = setInterval(read, 6000);
    return () => {
      stale = true;
      clearInterval(t);
    };
  }, [open, info?.demo, settings, tick]);

  async function post(key: string, route: string, body: Record<string, unknown> = {}) {
    setBusy(key);
    setErr(null);
    try {
      await runnerFetch(settings, route, { method: "POST", body: JSON.stringify(body) });
      refresh();
      return true;
    } catch (e) {
      setErr((e as Error).message);
      return false;
    } finally {
      setBusy(null);
    }
  }

  if (info?.demo) return <p className="card px-3 py-6 text-center text-sm text-muted">데모에서는 총괄 통제를 쓸 수 없습니다.</p>;
  if (!open) return <p className="card px-3 py-6 text-center text-sm text-muted">러너에 연결되면 표시됩니다</p>;

  return (
    <div className="space-y-3">
      <AsksPanel runner={runner} onChange={() => setTick((n) => n + 1)} />
      <section className="card">
        <header className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-3 py-2.5">
          <h2 className="text-sm font-medium">총괄 통제</h2>
          {o?.frozen ? <span className="badge border-danger/60 text-danger">전체 멈춤</span> : <span className="badge border-ok/60 text-ok">돌아가는 중</span>}
          <span className="text-xs text-muted">모든 프로젝트에서 사람이 할 일과 전체 AI를 멈추는 스위치.</span>
        </header>
        {o && (
          <div className="grid grid-cols-2 gap-px border-b border-border bg-border text-center sm:grid-cols-4">
            <Tile label="실행" value={o.sessions.running} />
            <Tile label="입력 기다림" value={o.sessions.waiting} warn={o.sessions.waiting > 0} />
            <Tile label="오류" value={o.sessions.error} danger={o.sessions.error > 0} />
            <Tile label="오늘 추정 비용" value={`$${o.todayCostUsd.toFixed(2)}${o.dailyBudgetUsd !== null ? ` / $${o.dailyBudgetUsd}` : ""}`} warn={o.dailyBudgetUsd !== null && o.todayCostUsd >= o.dailyBudgetUsd * 0.8} />
          </div>
        )}
        <ul className="divide-y divide-border/70">
          {o?.actions.length === 0 && <li className="px-3 py-3 text-xs text-muted">지금 사람이 할 일이 없습니다.</li>}
          {o?.actions.map((a, i) => (
            <li key={i} className="flex items-baseline gap-2 px-3 py-2 text-[13px]">
              <span className={`w-10 shrink-0 text-[11px] ${LEVEL[a.level]}`}>{a.level === "high" ? "급함" : a.level === "mid" ? "할 일" : "참고"}</span>
              <span className="min-w-0 flex-1">{a.text}</span>
              {a.target?.startsWith("ask:") && <span className="text-[11px] text-muted">위 부탁함에서 답하기</span>}
              {a.target?.includes("#r-") && (
                <button className="text-[11px] text-accent underline" onClick={onReports}>
                  보고서 열기
                </button>
              )}
            </li>
          ))}
        </ul>
        <div className="space-y-2 border-t border-border px-3 py-2.5">
          {o?.frozen ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 text-xs text-danger">
                {o.frozenBy} · {o.frozenAt ? when(o.frozenAt) : ""} · {o.reason ?? "사유 없음"}. 새 작업 시작과 자율 응답이 멈춰 있습니다.
              </span>
              <button className="btn btn-primary min-h-10 text-xs" disabled={busy !== null} onClick={() => void post("resume", "/control/resume")}>
                다시 시작
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <input className="input min-h-10 min-w-0 flex-1 text-sm" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="멈추는 이유 (선택)" />
              <button className="btn min-h-10 text-xs" disabled={busy !== null} onClick={() => void post("freeze", "/control/freeze", { reason }).then((ok) => ok && setReason(""))} title="새 세션 시작을 막고, 실행 중 세션을 수동 정책으로 바꿉니다. 다시 시작하면 정책이 돌아옵니다.">
                전체 멈춤
              </button>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted">하루 비용 한도 $</span>
            <input className="input min-h-9 w-24 text-sm" inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)} placeholder={o?.dailyBudgetUsd !== null && o?.dailyBudgetUsd !== undefined ? String(o.dailyBudgetUsd) : "없음"} />
            <button className="btn min-h-9 text-xs" disabled={busy !== null} onClick={() => void post("budget", "/control/budget", { dailyUsd: budget.trim() ? Number(budget) : null }).then((ok) => ok && setBudget(""))}>
              저장
            </button>
            <span className="text-[11px] text-muted">넘으면 저절로 전체 멈춤</span>
            {armStop ? (
              <button className="btn btn-danger ml-auto min-h-9 text-xs" disabled={busy !== null} onClick={() => void post("stop", "/control/stop-all", { confirm: true }).then(() => setArmStop(false))}>
                정말 모든 세션 끄기
              </button>
            ) : (
              <button className="btn btn-danger ml-auto min-h-9 text-xs" onClick={() => setArmStop(true)} title="PC에서만 됩니다">
                비상 정지
              </button>
            )}
          </div>
          {err && <p className="text-xs text-danger">{err}</p>}
        </div>
      </section>

      <Patrol runner={runner} onReports={onReports} onGo={onGo} />

      <Radar items={o?.radarTop ?? []} runner={runner} onPlaybook={onPlaybook} onTask={onTask} />

      <section className="card">
        <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5">
          <h2 className="text-sm font-medium">다이제스트</h2>
          <span className="text-xs text-muted">지난 7일: 작업·보고서·막힘·스킬과 다음 할 일.</span>
          <button className="btn ml-auto min-h-9 text-xs" disabled={busy !== null} onClick={() => void post("digest", "/control/digest", { send: true })}>
            메신저로 보내기
          </button>
        </header>
        <pre className="overflow-x-auto whitespace-pre-wrap px-3 py-2.5 text-xs text-foreground/90">{digest || "…"}</pre>
      </section>

      <Rules runner={runner} />
    </div>
  );
}

const ACTION_LABEL: Record<NonNullable<PatrolNote["action"]>["kind"], string> = {
  "commit-report": "보고서 열기",
  "open-report": "보고서 열기",
  "make-minutes": "회의록",
  "refresh-knowledge": "안내 페이지",
  calibrate: "한도 맞추기",
  resume: "",
  saver: "사용량",
};

/** The overall AI's own look around (every 10 minutes): what is about to go wrong or was left half done. */
function Patrol({ runner, onReports, onGo }: { runner: RunnerApi; onReports: () => void; onGo?: (section: "usage" | "knowledge" | "minutes") => void }) {
  const [notes, setNotes] = useState<PatrolNote[] | null>(null);
  const [at, setAt] = useState(0);
  const [busy, setBusy] = useState(false);
  const read = useCallback(
    (run: boolean) =>
      runnerFetch<{ notes: PatrolNote[]; at: number }>(runner.settings, run ? "/patrol/run" : "/patrol", run ? { method: "POST", body: "{}" } : undefined).then((r) => {
        setNotes(r.notes);
        setAt(r.at);
      }),
    [runner.settings],
  );
  useEffect(() => {
    void read(false).catch(() => undefined);
    const t = setInterval(() => void read(false).catch(() => undefined), 60_000);
    return () => clearInterval(t);
  }, [read]);
  const go = (n: PatrolNote) => {
    const k = n.action?.kind;
    if (k === "commit-report" || k === "open-report") onReports();
    else if (k === "make-minutes") onGo?.("minutes");
    else if (k === "refresh-knowledge") onGo?.("knowledge");
    else if (k === "calibrate" || k === "saver") onGo?.("usage");
  };
  return (
    <section className="card">
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5">
        <h2 className="text-sm font-medium">총괄 순찰</h2>
        <span className="text-xs text-muted">10분마다 둘러봄: 한도 임박, 커밋 안 된 동의, 오래된 검토, 열린 할 일, 낡은 안내 페이지.</span>
        {at > 0 && <span className="text-[11px] text-muted">{when(at)}</span>}
        <button className="btn ml-auto min-h-9 text-xs" disabled={busy} onClick={() => (setBusy(true), void read(true).finally(() => setBusy(false)))}>
          {busy ? "둘러보는 중…" : "지금 둘러보기"}
        </button>
      </header>
      <ul className="divide-y divide-border/70">
        {notes?.length === 0 && <li className="px-3 py-3 text-xs text-muted">특이 사항 없음.</li>}
        {notes?.map((n) => (
          <li key={n.id} className="flex items-baseline gap-2 px-3 py-2 text-[13px]">
            <span className={`w-10 shrink-0 text-[11px] ${LEVEL[n.level]}`}>{n.level === "high" ? "급함" : n.level === "mid" ? "할 일" : "참고"}</span>
            <span className="min-w-0 flex-1">{n.text}</span>
            {n.action && ACTION_LABEL[n.action.kind] && (
              <button className="text-[11px] text-accent underline" onClick={() => go(n)}>
                {ACTION_LABEL[n.action.kind]}
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Tile({ label, value, warn, danger }: { label: string; value: string | number; warn?: boolean; danger?: boolean }) {
  return (
    <div className="bg-surface px-2 py-2.5">
      <div className={`text-sm font-medium ${danger ? "text-danger" : warn ? "text-warn" : ""}`}>{value}</div>
      <div className="text-[11px] text-muted">{label}</div>
    </div>
  );
}

function Radar({ items, runner, onPlaybook, onTask }: { items: RadarItem[]; runner: RunnerApi; onPlaybook: (d: PlaybookInput) => void; onTask: (prompt: string, cwd: string) => void }) {
  const [err, setErr] = useState<string | null>(null);
  async function toPlaybook(i: RadarItem) {
    try {
      const r = await runnerFetch<{ draft: PlaybookInput }>(runner.settings, `/radar/${i.id}/playbook`);
      onPlaybook(r.draft);
    } catch (e) {
      setErr((e as Error).message);
    }
  }
  return (
    <section className="card">
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5">
        <h2 className="text-sm font-medium">막힘 레이더</h2>
        <span className="text-xs text-muted">최근 2주 되풀이된 오류·실패·검토 지적. 한 세션은 3번까지만 셉니다.</span>
      </header>
      <ul className="divide-y divide-border/70">
        {items.length === 0 && <li className="px-3 py-3 text-xs text-muted">되풀이된 막힘이 없습니다.</li>}
        {items.map((i) => (
          <li key={i.id} className="space-y-1 px-3 py-2.5">
            <div className="flex items-baseline gap-2">
              <span className="w-10 shrink-0 text-[11px] text-warn">{i.count}번</span>
              <span className="min-w-0 flex-1 text-[13px]">{i.title}</span>
            </div>
            <p className="pl-12 text-[11px] text-muted">
              세션 {i.sessions}개 · 마지막 {when(i.lastAt)}
              {i.peakShare > 0.6 && i.rawCount >= 3 ? " · 한 날에 몰림(습관이 아니라 그날 문제일 수 있음)" : ""}
            </p>
            <div className="flex flex-wrap gap-2 pl-12">
              <button className="btn min-h-9 text-xs" onClick={() => void toPlaybook(i)}>
                난제 사전에 남기기
              </button>
              {i.folders[0] && (
                <button className="btn min-h-9 text-xs" onClick={() => onTask(`이 오류가 최근 ${i.count}번 반복됐습니다. 원인을 찾아 고치고, 다시 생기지 않게 시험을 더하세요.\n\n증상:\n${i.evidence.map((e) => `- ${e.text}`).join("\n")}`, i.folders[0])}>
                  고치는 작업으로
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {err && <p className="px-3 py-2 text-xs text-danger">{err}</p>}
    </section>
  );
}

function Rules({ runner }: { runner: RunnerApi }) {
  const { folders } = useRepos(runner);
  const [cwd, setCwd] = useState("");
  const repo = cwd || folders[0] || "";
  const [p, setP] = useState<GovernancePolicyInfo | null>(null);
  const [saved, setSaved] = useState(false);
  const [paths, setPaths] = useState("");
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!repo) return;
    let stale = false;
    runnerFetch<{ policy: GovernancePolicyInfo; saved: boolean }>(runner.settings, `/governance?cwd=${encodeURIComponent(repo)}`)
      .then((r) => {
        if (stale) return;
        setP(r.policy);
        setSaved(r.saved);
        setPaths(r.policy.protectedPaths.join("\n"));
        setMsg(null);
      })
      .catch((e: Error) => !stale && (setP(null), setMsg(e.message)));
    return () => {
      stale = true;
    };
  }, [repo, runner.settings]);

  async function save() {
    if (!p) return;
    try {
      const r = await runnerFetch<{ policy: GovernancePolicyInfo }>(runner.settings, "/governance", { method: "POST", body: JSON.stringify({ cwd: repo, policy: { ...p, protectedPaths: paths.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) } }) });
      setP(r.policy);
      setSaved(true);
      setMsg("저장했습니다(.devhub/governance.json). 커밋하면 팀 모두에게 같은 규칙이 적용됩니다.");
    } catch (e) {
      setMsg((e as Error).message);
    }
  }

  const num = (k: "requiredApprovals" | "protectedApprovals", label: string) => (
    <label className="flex items-center gap-2 text-xs">
      <span className="w-40 text-muted">{label}</span>
      <input className="input min-h-9 w-16 text-sm" type="number" min={0} max={9} value={p?.[k] ?? 0} onChange={(e) => p && setP({ ...p, [k]: Number(e.target.value) })} />
      <span className="text-muted">명</span>
    </label>
  );
  const check = (k: "autoReport" | "blockSecrets" | "blockDanglingRefs" | "aiOwnerCanApprove", label: string) => (
    <label className="flex min-h-8 items-center gap-2 text-xs">
      <input type="checkbox" checked={p?.[k] ?? false} onChange={(e) => p && setP({ ...p, [k]: e.target.checked })} />
      <span>{label}</span>
    </label>
  );

  return (
    <section className="card">
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5">
        <h2 className="text-sm font-medium">변경 규칙</h2>
        <span className="text-xs text-muted">저장소마다, git으로 팀과 공유.</span>
        {p && !saved && <span className="badge border-warn/60 text-warn">기본값 · 저장 전</span>}
      </header>
      <div className="space-y-2 px-3 py-2.5">
        <div className="flex gap-2">
          <RepoPicker id="rule-repos" value={repo} onChange={setCwd} folders={folders} />
        </div>
        {p && (
          <>
            {num("requiredApprovals", "동의해야 하는 사람(작성자 제외)")}
            {num("protectedApprovals", "보호 경로일 때")}
            <label className="block text-xs">
              <span className="label">보호 경로 (한 줄에 하나, glob)</span>
              <textarea className="input min-h-24 w-full font-mono text-xs" value={paths} onChange={(e) => setPaths(e.target.value)} />
            </label>
            {check("autoReport", "AI 세션이 파일을 바꾸고 끝나면 총괄 AI가 보고서를 저절로 씀")}
            {check("blockSecrets", "새 줄에 비밀값처럼 보이는 값이 있으면 커밋 막기")}
            {check("blockDanglingRefs", "지운 이름을 다른 곳에서 아직 쓰면 커밋 막기")}
            {check("aiOwnerCanApprove", "AI에게 일을 맡긴 사람도 그 AI의 변경에 동의할 수 있음(혼자 쓰면 켜 두고, 팀이면 끄기)")}
            <button className="btn btn-primary min-h-10 text-xs" onClick={() => void save()}>
              규칙 저장
            </button>
          </>
        )}
        {msg && <p className="text-xs text-foreground/80">{msg}</p>}
      </div>
    </section>
  );
}
