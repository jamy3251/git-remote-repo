"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { PmDecision, PmProject, PmProposal, PmTask } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { shortPath } from "./labels";

type Load = { state: "loading" } | { state: "ready"; projects: PmProject[] } | { state: "error"; message: string };

const TASK_ORDER: Record<PmTask["status"], number> = { doing: 0, todo: 1, done: 2, dropped: 3 };
const TASK_MARK: Record<PmTask["status"], { text: string; cls: string }> = {
  doing: { text: "진행", cls: "text-accent" },
  todo: { text: "할 일", cls: "text-foreground/80" },
  done: { text: "끝", cls: "text-ok" },
  dropped: { text: "그만둠", cls: "text-muted" },
};

/**
 * The project manager AI of each project: the direction a person wrote, the plan it keeps, the next
 * task it proposes (started with one tap), and decisions it asked two AIs about.
 */
export function PmView({ runner, className = "" }: { runner: RunnerApi; className?: string }) {
  const { settings, status, info, worklog, sessions } = runner;
  const open = status === "open";
  const demo = info?.demo === true;
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [reload, setReload] = useState(0);
  const [pick, setPick] = useState<string | null>(null);
  const finished = worklog.length;

  useEffect(() => {
    if (!open || demo) return;
    let stale = false;
    const read = () =>
      runnerFetch<{ projects: PmProject[] }>(settings, "/pm")
        .then((r) => !stale && setLoad({ state: "ready", projects: r.projects }))
        .catch((e: Error) => !stale && setLoad({ state: "error", message: e.message }));
    void read();
    // The PM thinks in the background (a review, two AIs answering): look again every few seconds.
    const t = setInterval(read, 5000);
    return () => {
      stale = true;
      clearInterval(t);
    };
  }, [open, demo, settings, finished, reload]);

  const refresh = useCallback(() => setReload((n) => n + 1), []);
  const folders = useMemo(() => [...new Set([...sessions.map((s) => s.cwd), ...worklog.map((e) => e.worktree?.original ?? e.cwd)])].slice(0, 12), [sessions, worklog]);

  if (demo) return null;
  const projects = open && load.state === "ready" ? load.projects : null;
  const current = projects?.find((p) => p.root === pick) ?? projects?.[0] ?? null;
  const waiting = projects?.reduce((n, p) => n + p.proposals.filter((x) => x.status === "open").length + p.decisions.filter((d) => d.status === "ready").length, 0) ?? 0;

  return (
    <section className={`card ${className}`}>
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-3 py-2.5">
        <h2 className="text-sm font-medium">PM</h2>
        <span className="text-xs text-muted">방향을 정해 두면 다음 작업을 제안하고, 큰 결정은 두 AI에게 물어 정리합니다.</span>
        {waiting > 0 && <span className="text-xs font-medium text-warn">결정 기다림 {waiting}</span>}
        {projects && projects.length > 1 && (
          <select className="input ml-auto min-h-9 w-auto max-w-[50%] text-xs" value={current?.root ?? ""} onChange={(e) => setPick(e.target.value)}>
            {projects.map((p) => (
              <option key={p.root} value={p.root}>
                {p.name}
              </option>
            ))}
          </select>
        )}
      </header>
      {!open && <p className="px-3 py-6 text-center text-sm text-muted">러너에 연결되면 표시됩니다</p>}
      {open && load.state === "loading" && <p className="px-3 py-6 text-center text-sm text-muted">읽는 중…</p>}
      {open && load.state === "error" && <p className="px-3 py-6 text-center text-sm text-danger">PM을 읽지 못했습니다: {load.message}</p>}
      {projects && projects.length === 0 && <Start runner={runner} folders={folders} onStarted={refresh} />}
      {current && <Project key={current.root} p={current} runner={runner} onChanged={refresh} />}
      {projects && projects.length > 0 && (
        <details className="border-t border-border px-3 py-2 text-xs">
          <summary className="cursor-pointer text-muted">다른 프로젝트에 PM 두기</summary>
          <Start runner={runner} folders={folders.filter((f) => !projects.some((p) => f === p.root || f.startsWith(p.root)))} onStarted={refresh} compact />
        </details>
      )}
    </section>
  );
}

function Start({ runner, folders, onStarted, compact = false }: { runner: RunnerApi; folders: string[]; onStarted: () => void; compact?: boolean }) {
  const [cwd, setCwd] = useState(folders[0] ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const value = cwd || folders[0] || "";

  async function start() {
    setBusy(true);
    setErr(null);
    try {
      await runnerFetch(runner.settings, "/pm/init", { method: "POST", body: JSON.stringify({ cwd: value }) });
      onStarted();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={compact ? "space-y-2 pt-2" : "space-y-2 px-3 py-4"}>
      {!compact && <p className="text-sm text-muted">프로젝트 폴더에 방향 문서(.devhub/brief.md)를 만들면 그 프로젝트의 세션이 끝날 때마다 PM이 계획을 고치고 다음 작업을 제안합니다. 문서는 git으로 팀과 공유됩니다.</p>}
      <div className="flex flex-wrap gap-2">
        <input className="input min-h-10 min-w-0 flex-1 font-mono text-xs" list="pm-folders" value={value} onChange={(e) => setCwd(e.target.value)} placeholder="프로젝트 폴더" />
        <datalist id="pm-folders">
          {folders.map((f) => (
            <option key={f} value={f} />
          ))}
        </datalist>
        <button className="btn btn-primary min-h-10 text-xs" disabled={busy || !value.trim()} onClick={() => void start()}>
          {busy ? "만드는 중…" : "PM 두기"}
        </button>
      </div>
      {err && <p className="text-xs text-danger">{err}</p>}
    </div>
  );
}

function Project({ p, runner, onChanged }: { p: PmProject; runner: RunnerApi; onChanged: () => void }) {
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [showDone, setShowDone] = useState(false);

  async function call(key: string, route: string, body: Record<string, unknown> = {}, method = "POST") {
    setBusy(key);
    setErr(null);
    try {
      await runnerFetch(runner.settings, route, { method, body: JSON.stringify({ root: p.root, ...body }) });
      onChanged();
      return true;
    } catch (e) {
      setErr((e as Error).message);
      return false;
    } finally {
      setBusy(null);
    }
  }

  const openProposals = p.proposals.filter((x) => x.status === "open");
  const liveDecisions = p.decisions.filter((d) => d.status === "consulting" || d.status === "ready");
  const decided = p.decisions.filter((d) => d.status === "decided").slice(0, 3);
  const tasks = [...p.tasks].sort((a, b) => TASK_ORDER[a.status] - TASK_ORDER[b.status]);
  const shown = showDone ? tasks : tasks.filter((t) => t.status === "doing" || t.status === "todo");
  const hidden = tasks.length - shown.length;

  return (
    <div className="divide-y divide-border/70">
      <div className="px-3 py-2.5">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-sm font-medium">{p.name}</span>
          <span className="truncate font-mono text-[11px] text-muted">{shortPath(p.root, 40)}</span>
          <button className="btn ml-auto min-h-9 text-xs" disabled={p.reviewing || busy !== null} onClick={() => void call("review", "/pm/review")}>
            {p.reviewing ? "PM이 보는 중…" : "지금 검토"}
          </button>
        </div>
        {p.note && <p className="mt-1 text-[13px] text-foreground/90">{p.note}</p>}
        {p.error && <p className="mt-1 text-xs text-danger">{p.error}</p>}
        {err && <p className="mt-1 text-xs text-danger">{err}</p>}
      </div>

      {openProposals.map((x) => (
        <ProposalCard key={x.id} x={x} busy={busy} onStart={() => void call(`start-${x.id}`, `/pm/proposals/${x.id}/start`)} onDismiss={() => void call(`dismiss-${x.id}`, `/pm/proposals/${x.id}/dismiss`)} />
      ))}

      {liveDecisions.map((d) => (
        <DecisionCard key={d.id} d={d} busy={busy} onAsk={() => void call(`ask-${d.id}`, "/pm/ask", { decisionId: d.id })} onDecide={(chosen) => call(`decide-${d.id}`, `/pm/decisions/${d.id}/decide`, { chosen })} onDismiss={() => void call(`drop-${d.id}`, `/pm/decisions/${d.id}/dismiss`)} />
      ))}

      <div className="px-3 py-2.5">
        <div className="flex items-baseline gap-2">
          <h3 className="text-xs font-medium text-muted">계획</h3>
          {hidden > 0 && (
            <button className="text-[11px] text-muted underline" onClick={() => setShowDone(true)}>
              끝난 일 {hidden}개 보기
            </button>
          )}
        </div>
        {tasks.length === 0 ? (
          <p className="mt-1 text-xs text-muted">아직 계획이 없습니다. &ldquo;지금 검토&rdquo;를 누르거나 이 프로젝트에서 세션을 하나 끝내면 PM이 만듭니다.</p>
        ) : (
          <ul className="mt-1 space-y-1">
            {shown.map((t, i) => (
              <li key={`${t.title}-${i}`} className="flex items-baseline gap-2 text-[13px]">
                <span className={`w-10 shrink-0 text-[11px] ${TASK_MARK[t.status].cls}`}>{TASK_MARK[t.status].text}</span>
                <span className={`min-w-0 flex-1 ${t.status === "done" || t.status === "dropped" ? "text-muted line-through decoration-muted/40" : ""}`}>{t.title}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <AskBox busy={busy} onAsk={(question, why) => call("ask-new", "/pm/ask", { question, why })} />

      {decided.length > 0 && (
        <div className="px-3 py-2.5">
          <h3 className="text-xs font-medium text-muted">최근 결정</h3>
          <ul className="mt-1 space-y-1 text-[13px]">
            {decided.map((d) => (
              <li key={d.id}>
                <span className="text-foreground/80">{d.question}</span> <span className="text-muted">→</span> <span className="font-medium">{d.chosen}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <BriefEditor p={p} busy={busy} onSave={(brief) => call("brief", "/pm/brief", { brief }, "PUT")} />
    </div>
  );
}

function ProposalCard({ x, busy, onStart, onDismiss }: { x: PmProposal; busy: string | null; onStart: () => void; onDismiss: () => void }) {
  const [show, setShow] = useState(false);
  return (
    <div className="bg-accent/5 px-3 py-2.5">
      <div className="text-[11px] font-medium text-accent">다음 작업 제안</div>
      <div className="mt-0.5 text-sm font-medium">{x.name}</div>
      {x.reason && <p className="text-xs text-muted">{x.reason}</p>}
      {x.goal && <p className="mt-1 text-xs">완료 기준: {x.goal}</p>}
      <button className="mt-1 text-[11px] text-muted underline" onClick={() => setShow((v) => !v)}>
        {show ? "지시서 접기" : "지시서 보기"}
      </button>
      {show && <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap rounded border border-border bg-background p-2 text-[12px] leading-snug">{x.prompt}</pre>}
      {x.allow && x.allow.length > 0 && (
        <p className="mt-1 text-xs">
          시작하면 이 명령만 묻지 않고 실행합니다:{" "}
          {x.allow.map((c) => (
            <code key={c} className="mr-1 rounded border border-border bg-background px-1 py-0.5 font-mono text-[11px]">
              {c}
            </code>
          ))}
        </p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button className="btn btn-primary min-h-10 text-xs" disabled={busy !== null} onClick={onStart}>
          {busy === `start-${x.id}` ? "시작하는 중…" : "시작"}
        </button>
        <button className="btn min-h-10 text-xs" disabled={busy !== null} onClick={onDismiss}>
          넘기기
        </button>
        <span className="text-[11px] text-muted">{x.preset} · 자율 정책으로 시작(질문은 방향 안에서 PM이 답함)</span>
      </div>
    </div>
  );
}

function DecisionCard({ d, busy, onAsk, onDecide, onDismiss }: { d: PmDecision; busy: string | null; onAsk: () => void; onDecide: (chosen: string) => Promise<boolean>; onDismiss: () => void }) {
  const [own, setOwn] = useState("");
  const consulting = d.status === "consulting";
  return (
    <div className="bg-warn/5 px-3 py-2.5">
      <div className="text-[11px] font-medium text-warn">{consulting ? "두 AI에게 묻는 중" : "정할 것"}</div>
      <div className="mt-0.5 text-sm font-medium">{d.question}</div>
      {d.why && <p className="text-xs text-muted">{d.why}</p>}
      {d.opinions.length > 0 && (
        <div className="mt-2 space-y-1.5">
          {d.opinions.map((o) => (
            <details key={o.sessionId} className="rounded border border-border bg-background px-2 py-1.5 text-xs">
              <summary className="cursor-pointer">
                <span className="font-medium">{o.reviewer === "codex" ? "Codex" : "Claude"}</span>{" "}
                <span className="text-muted">{o.status === "running" ? "답하는 중…" : o.status === "failed" ? "답 없음" : (o.answer.split("\n")[0] ?? "").slice(0, 80)}</span>
              </summary>
              {o.answer && <pre className="mt-1 whitespace-pre-wrap text-[12px] leading-snug">{o.answer}</pre>}
            </details>
          ))}
        </div>
      )}
      {d.summary && <p className="mt-2 text-[13px]">{d.summary}</p>}
      {!consulting && (
        <div className="mt-2 space-y-2">
          {d.options.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {d.options.map((o, i) => (
                <button key={i} className={`btn min-h-10 text-left text-xs ${d.recommended === i ? "btn-primary" : ""}`} disabled={busy !== null} onClick={() => void onDecide(o)}>
                  {o}
                  {d.recommended === i ? " (PM 추천)" : ""}
                </button>
              ))}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <input className="input min-h-10 min-w-0 flex-1 text-xs" value={own} onChange={(e) => setOwn(e.target.value)} placeholder={d.options.length ? "다르게 정하려면 직접 쓰기" : "결정을 직접 쓰기"} />
            <button className="btn min-h-10 text-xs" disabled={busy !== null || !own.trim()} onClick={() => void onDecide(own).then((ok) => ok && setOwn(""))}>
              이걸로 결정
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            {d.opinions.length === 0 && (
              <button className="btn min-h-9 text-xs" disabled={busy !== null} onClick={onAsk}>
                {busy === `ask-${d.id}` ? "묻는 중…" : "두 AI에게 의견 받기"}
              </button>
            )}
            <button className="btn min-h-9 text-xs" disabled={busy !== null} onClick={onDismiss}>
              넘기기
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function AskBox({ busy, onAsk }: { busy: string | null; onAsk: (question: string, why: string) => Promise<boolean> }) {
  const [q, setQ] = useState("");
  return (
    <div className="px-3 py-2.5">
      <h3 className="text-xs font-medium text-muted">두 AI에게 묻기</h3>
      <div className="mt-1 flex flex-wrap gap-2">
        <input className="input min-h-10 min-w-0 flex-1 text-xs" value={q} onChange={(e) => setQ(e.target.value)} placeholder="예: 결제 재시도를 큐로 돌릴까, 요청 안에서 할까?" />
        <button className="btn min-h-10 text-xs" disabled={busy !== null || !q.trim()} onClick={() => void onAsk(q, "").then((ok) => ok && setQ(""))}>
          {busy === "ask-new" ? "묻는 중…" : "묻기"}
        </button>
      </div>
      <p className="mt-1 text-[11px] text-muted">Claude와 Codex가 코드를 읽기만 하며 각자 의견을 내고, PM이 비교해 추천합니다. 정한 것은 .devhub/decisions에 남습니다.</p>
    </div>
  );
}

function BriefEditor({ p, busy, onSave }: { p: PmProject; busy: string | null; onSave: (brief: string) => Promise<boolean> }) {
  const [text, setText] = useState<string | null>(null);
  const value = text ?? p.brief;
  return (
    <details className="px-3 py-2.5">
      <summary className="cursor-pointer text-xs font-medium text-muted">방향 문서 (.devhub/brief.md)</summary>
      <textarea className="input mt-2 min-h-48 w-full font-mono text-[12px] leading-snug" value={value} onChange={(e) => setText(e.target.value)} />
      <div className="mt-2 flex items-center gap-2">
        <button className="btn btn-primary min-h-9 text-xs" disabled={busy !== null || text === null || !value.trim()} onClick={() => void onSave(value).then((ok) => ok && setText(null))}>
          {busy === "brief" ? "저장하는 중…" : "저장"}
        </button>
        <span className="text-[11px] text-muted">PM과 슈퍼바이저가 이 문서를 기준으로 판단합니다. 커밋하면 팀이 같이 씁니다.</span>
      </div>
    </details>
  );
}
