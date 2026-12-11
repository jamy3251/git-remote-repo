"use client";

import { useEffect, useState } from "react";
import type { Policy, SessionInfo, WorkspaceInfo } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { Sparkline } from "./sparkline";
import { TerminalScreen } from "./terminal-screen";
import { CodePlaceLine, useCodePlace } from "./code-place";
import { fmtDuration, policyLabel, policyOptions, shortPath, stateMeta, sessionTitle } from "./labels";

interface Props {
  session: SessionInfo;
  workspace: WorkspaceInfo | undefined;
  runner: RunnerApi;
}

export function SessionCard({ session: s, workspace, runner }: Props) {
  const [goalDraft, setGoalDraft] = useState<string | null>(null);
  const [quick, setQuick] = useState("");
  const [showWork, setShowWork] = useState(false);
  const [showTerm, setShowTerm] = useState(false);
  const [, tick] = useState(0);
  const meta = stateMeta[s.state];
  const running = s.status === "running";
  // A conversation can be closed after it writes its handoff record (the runner asks it, then closes).
  const canWrap = running && s.interactive && (s.agent === "claude" || s.agent === "codex");
  const [wrap, setWrap] = useState<"idle" | "asked" | "error">("idle");
  async function wrapUp() {
    try {
      const r = await runnerFetch<{ mode: "asked" | "closed" }>(runner.settings, `/sessions/${s.id}/wrapup`, { method: "POST", body: "{}" });
      setWrap(r.mode === "asked" ? "asked" : "idle");
    } catch {
      setWrap("error");
    }
  }
  const [place] = useCodePlace(runner, s.cwd);

  // Elapsed-time ticker for running sessions.
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [running]);

  // Workspace refresh while expanded.
  useEffect(() => {
    if (!showWork) return;
    runner.requestWorkspace(s.id);
    const t = setInterval(() => runner.requestWorkspace(s.id), 20_000);
    return () => clearInterval(t);
  }, [showWork, s.id, runner]);

  function sendQuick(data: string) {
    if (!running) return;
    runner.input([s.id], data);
  }

  const attention = s.state === "waiting_input" || s.state === "error" || s.suggestion !== null;

  return (
    <article id={`session-${s.id}`} className={`card overflow-hidden ${attention ? "border-warn/50" : ""}`}>
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 pt-2.5">
        <span className={`inline-block h-2.5 w-2.5 rounded-full ${meta.dot} ${s.state === "working" ? "animate-pulse" : ""}`} />
        <span className="font-medium">{sessionTitle(s)}</span>
        <span className="badge">{s.preset}</span>
        {s.tags.includes("pc") && (
          <span className="badge border-accent/50 text-accent" title="PC 콘솔(dclaude)에서 시작해 PC 창과 화면을 공유합니다">
            PC 공유
          </span>
        )}
        <span className={`badge ${meta.cls}`}>{meta.label}</span>
        {running && (
          <span
            className={`badge ${s.signal === "hook" ? "border-ok/50 text-ok" : "border-border text-muted"}`}
            title={s.signal === "hook" ? "Claude Code가 hook으로 직접 알려 준 상태입니다" : "터미널 출력을 읽어 추정한 상태입니다. 틀릴 수 있습니다"}
          >
            {s.signal === "hook" ? "확정" : "추정"}
          </span>
        )}
        <span className="ml-auto text-xs text-muted">{running ? fmtDuration(s.createdAt, null) : `${s.status}${s.exitCode !== null ? ` · code ${s.exitCode}` : ""}`}</span>
      </header>
      <div className="px-3 pb-1 text-xs text-muted">
        <span>{s.stateReason}</span>
        <span className="mx-1.5">·</span>
        <span className="font-mono" title={s.cwd}>
          {shortPath(s.cwd)}
        </span>
        <CodePlaceLine place={place} />
      </div>
      {s.lastLine && (
        <pre className="mx-3 mb-2 truncate rounded bg-background px-2 py-1 font-mono text-[11px] text-foreground/90" title={s.lastLine}>
          {s.lastLine}
        </pre>
      )}

      {s.suggestion && (
        <div className={`mx-3 mb-2 rounded-md border px-3 py-2 text-xs ${s.suggestion.kind === "escalate" ? "border-warn/60 bg-warn/5" : "border-accent/50 bg-accent/5"}`}>
          <div className="flex items-center gap-2">
            <span className="font-medium text-foreground">{s.suggestion.kind === "escalate" ? "사람 확인 필요" : "슈퍼바이저 제안"}</span>
            <span className="text-muted">
              {s.suggestion.source === "brain" ? "AI" : "규칙"} · 신뢰도 {Math.round(s.suggestion.confidence * 100)}%
            </span>
          </div>
          <div className="mt-1 text-foreground">{s.suggestion.label}</div>
          <div className="text-muted">{s.suggestion.rationale}</div>
          {s.suggestion.allow && (
            <div className="mt-1.5 text-muted">
              허용 목록에 넣으면 다음부터 자율 정책에서 스스로 승인합니다: <span className="break-all font-mono text-foreground">{s.suggestion.allow.rule}</span>
            </div>
          )}
          <div className="mt-2 flex flex-wrap gap-2">
            {s.suggestion.kind === "respond" && (
              <button className="btn btn-primary min-h-10" onClick={() => runner.decideSuggestion(s.id, s.suggestion!.id, "approve")}>
                승인
              </button>
            )}
            {s.suggestion.allow && (
              <button className="btn min-h-10" title={s.suggestion.allow.file} onClick={() => runner.decideSuggestion(s.id, s.suggestion!.id, "allow")}>
                승인하고 허용 목록에 추가
              </button>
            )}
            <button className="btn min-h-10" onClick={() => runner.decideSuggestion(s.id, s.suggestion!.id, "dismiss")}>
              {s.suggestion.kind === "respond" ? "무시" : "확인"}
            </button>
          </div>
        </div>
      )}

      {/* Steering controls only make sense while the session runs. */}
      {running && (
        <div className="grid gap-2 px-3 pb-2 sm:grid-cols-[1fr_auto]">
          <label className="min-w-0">
            <span className="label">목표</span>
            <input
              className="input min-h-10"
              value={goalDraft ?? s.goal ?? ""}
              placeholder="슈퍼바이저가 판단할 때 쓸 목표"
              onChange={(e) => setGoalDraft(e.target.value)}
              onBlur={() => {
                if (goalDraft !== null && goalDraft !== (s.goal ?? "")) runner.setGoal(s.id, goalDraft.trim() || null);
                setGoalDraft(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur();
              }}
            />
          </label>
          <label>
            <span className="label">정책</span>
            <select className="input min-h-10 sm:w-28" value={s.policy} onChange={(e) => runner.setPolicy(s.id, e.target.value as Policy)}>
              {policyOptions.map((p) => (
                <option key={p} value={p}>
                  {policyLabel[p]}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      {running && (
        <form
          className="flex gap-2 px-3 pb-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!quick.trim() && quick !== "") return;
            sendQuick(`${quick}\r`);
            setQuick("");
          }}
        >
          <input className="input min-h-10 font-mono" value={quick} onChange={(e) => setQuick(e.target.value)} placeholder="세션에 입력…" disabled={!running} enterKeyHint="send" />
          <button className="btn btn-primary min-h-10 shrink-0 whitespace-nowrap" type="submit" disabled={!running}>
            전송
          </button>
        </form>
      )}
      <div className="flex flex-wrap gap-1.5 px-3 pb-2">
        {running && (
          <>
            <button className="btn min-h-9 px-2 text-xs" disabled={!running} onClick={() => sendQuick("y\r")}>
              y ⏎
            </button>
            <button className="btn min-h-9 px-2 text-xs" disabled={!running} onClick={() => sendQuick("\r")}>
              ⏎
            </button>
            <button className="btn min-h-9 px-2 text-xs" disabled={!running} onClick={() => sendQuick("\u0003")}>
              Ctrl+C
            </button>
            <button className="btn min-h-9 px-2 text-xs" disabled={!running} onClick={() => sendQuick("\u001b")}>
              Esc
            </button>
          </>
        )}
        <span className="ml-auto flex gap-1.5">
          <button className={`btn min-h-9 px-2 text-xs ${showWork ? "border-accent text-foreground" : ""}`} onClick={() => setShowWork((v) => !v)}>
            작업 현황
          </button>
          <button className={`btn min-h-9 px-2 text-xs ${showTerm ? "border-accent text-foreground" : ""}`} onClick={() => setShowTerm((v) => !v)}>
            터미널
          </button>
          {canWrap && (
            <button
              className="btn min-h-9 px-2 text-xs"
              disabled={wrap === "asked"}
              title="AI에게 인계 기록을 쓰게 한 뒤 닫습니다. 기록을 쓰지 않는 폴더면 바로 닫습니다."
              onClick={() => void wrapUp()}
            >
              {wrap === "asked" ? "기록 쓰는 중…" : wrap === "error" ? "다시 시도" : "기록 남기고 종료"}
            </button>
          )}
          <button className="btn btn-danger min-h-9 px-2 text-xs" onClick={() => (running ? runner.kill([s.id]) : runner.remove([s.id]))}>
            {running ? "종료" : "닫기"}
          </button>
        </span>
      </div>

      {showWork && <WorkspaceView workspace={workspace} />}
      {showTerm && <TerminalScreen session={s} runner={runner} onClose={() => setShowTerm(false)} />}
    </article>
  );
}

function WorkspaceView({ workspace }: { workspace: WorkspaceInfo | undefined }) {
  if (!workspace) {
    return <div className="border-t border-border px-3 py-2 text-xs text-muted">작업 현황을 불러오는 중…</div>;
  }
  const g = workspace.git;
  const files = g?.changed ?? [];
  const shown = files.slice(0, 20);
  return (
    <div className="space-y-2 border-t border-border px-3 py-2 text-xs">
      <div>
        <div className="mb-1 flex items-center justify-between text-muted">
          <span>출력 활동 · 최근 30분</span>
          <span>{workspace.activity.reduce((a, b) => a + b, 0).toLocaleString()} bytes</span>
        </div>
        <Sparkline values={workspace.activity} height={28} title="세션 출력 활동" />
      </div>
      {g ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="badge font-mono">{g.branch}</span>
            {(g.ahead > 0 || g.behind > 0) && (
              <span className="text-muted">
                ↑{g.ahead} ↓{g.behind}
              </span>
            )}
            <span className="text-ok">+{g.insertions}</span>
            <span className="text-danger">-{g.deletions}</span>
            <span className="text-muted">변경 파일 {files.length}</span>
          </div>
          {shown.length > 0 && (
            <ul className="divide-y divide-border rounded border border-border">
              {shown.map((f) => (
                <li key={f.path} className="flex items-center gap-2 px-2 py-1 font-mono">
                  <span className={`w-5 shrink-0 ${f.status.includes("D") ? "text-danger" : f.status === "?" ? "text-muted" : "text-warn"}`}>{f.status}</span>
                  <span className="min-w-0 flex-1 truncate" title={f.path}>
                    {f.path}
                  </span>
                  <span className="shrink-0 text-ok">+{f.insertions}</span>
                  <span className="shrink-0 text-danger">-{f.deletions}</span>
                </li>
              ))}
              {files.length > shown.length && <li className="px-2 py-1 text-muted">+{files.length - shown.length}개 더</li>}
            </ul>
          )}
          {g.recentCommits.length > 0 && (
            <ul className="space-y-0.5">
              {g.recentCommits.map((c) => (
                <li key={c.sha} className="flex gap-2">
                  <span className="shrink-0 font-mono text-muted">{c.sha}</span>
                  <span className="min-w-0 flex-1 truncate">{c.subject}</span>
                  <span className="shrink-0 text-muted">{c.when}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <p className="text-muted">git 저장소가 아니거나 git을 읽을 수 없습니다.</p>
      )}
    </div>
  );
}
