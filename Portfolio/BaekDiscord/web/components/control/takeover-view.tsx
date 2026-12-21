"use client";

import { useEffect, useState } from "react";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { fmtTime } from "./labels";
import { WebChatsPane } from "./web-chats";

interface Turn {
  role: "user" | "assistant" | "tool" | "summary";
  text: string;
  file?: string;
  cmd?: string;
}

interface Conv {
  agent: "claude" | "codex";
  id: string;
  cwd: string;
  title: string;
  firstPrompt: string;
  lastPrompt: string;
  updatedAt: number;
  bytes: number;
  model?: string | null;
  effort?: string | null;
}

const TARGETS: Array<{ id: string; label: string }> = [
  { id: "claude", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "claude-print", label: "Claude 한 번 실행" },
  { id: "codex-exec", label: "Codex 한 번 실행" },
];
const AGENT = { claude: "Claude Code", codex: "Codex" } as const;

/**
 * Taking over another AI's conversation (runner/src/takeover.ts): every Claude Code and Codex conversation
 * on the PC, picked here, goes on in a new session with its history and memory.
 */
export function TakeoverView({ runner, onStarted }: { runner: RunnerApi; onStarted?: () => void }) {
  const [tab, setTab] = useState<"pc" | "web">("pc");
  return (
    <div className="space-y-3">
      <div className="flex gap-1" role="tablist">
        {(
          [
            ["pc", "Claude Code·Codex 대화"],
            ["web", "웹 대화 (claude.ai·ChatGPT)"],
          ] as const
        ).map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} className={`btn min-h-9 text-xs ${tab === id ? "border-accent text-accent" : ""}`} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>
      {tab === "pc" ? <PcTakeover runner={runner} onStarted={onStarted} /> : <WebChatsPane runner={runner} onStarted={onStarted} />}
    </div>
  );
}

function PcTakeover({ runner, onStarted }: { runner: RunnerApi; onStarted?: () => void }) {
  const { settings, status, info } = runner;
  const open = status === "open" && info?.demo !== true;
  const [convs, setConvs] = useState<Conv[] | null>(null);
  const [filter, setFilter] = useState("");
  const [picked, setPicked] = useState<Conv | null>(null);
  const [target, setTarget] = useState("claude");
  const [note, setNote] = useState("");
  const [worktree, setWorktree] = useState(false);
  const [keepDepth, setKeepDepth] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [brief, setBrief] = useState<string | null>(null);
  const [history, setHistory] = useState<Turn[] | null>(null);

  const [reload, setReload] = useState(0);
  const load = () => setReload((n) => n + 1);

  useEffect(() => {
    if (!open) return;
    let stale = false;
    runnerFetch<{ conversations: Conv[] }>(settings, "/conversations?limit=60")
      .then((r) => {
        if (stale) return;
        setConvs(r.conversations);
        setError(null);
      })
      .catch((e: Error) => !stale && setError(e.message));
    return () => {
      stale = true;
    };
  }, [open, settings, reload]);

  if (!open) return <p className="text-sm text-muted">러너에 연결하면 이 PC의 대화가 보입니다.</p>;

  const q = filter.trim().toLowerCase();
  const shown = (convs ?? []).filter((c) => !q || `${c.title} ${c.lastPrompt} ${c.cwd}`.toLowerCase().includes(q));

  async function showHistory() {
    if (!picked) return;
    setBusy(true);
    setError(null);
    setBrief(null);
    try {
      const r = await runnerFetch<{ turns: Turn[] }>(settings, `/conversations/${picked.agent}/${picked.id}`);
      setHistory(r.turns);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function go(dryRun: boolean) {
    if (!picked) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const r = await runnerFetch<{ session?: { id: string; name: string }; queued?: { id: string }; plan: { resume: string | null; file: string; model?: string | null; effort?: string | null }; brief?: string }>(settings, "/takeover", {
        method: "POST",
        body: JSON.stringify({ agent: picked.agent, id: picked.id, target, note: note.trim() || undefined, dryRun, worktree, keepDepth }),
      });
      const depth = r.plan.effort ? ` · ${r.plan.model ? `${r.plan.model}, ` : ""}생각 깊이 ${r.plan.effort}` : "";
      if (dryRun) {
        setHistory(null);
        setBrief(r.brief ?? "");
      }
      else {
        setDone(r.session ? `시작했습니다: ${r.session.name}${r.plan.resume ? " (자기 대화를 그대로 이어감)" : " (정리 문서를 읽고 시작)"}${depth}` : r.queued ? "자리가 없어 대기열에 넣었습니다" : "시작했습니다");
        setBrief(null);
        onStarted?.();
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3 text-sm">
      <p className="text-xs text-muted">이 PC에서 Claude Code·Codex가 한 대화를 골라, 기록과 기억을 그대로 넘겨 이어서 일하게 합니다. 같은 AI면 자기 대화를 다시 열고, 다른 AI면 정리 문서(요청·바꾼 파일·따르던 계획·판단 이유·요약·기억·저장소 상태)를 읽고 시작합니다. 웹 AI나 다른 에이전트는 MCP 도구 devhub_resume으로 같은 문서를 읽고, 멈출 때 devhub_handoff로 인계 기록을 남깁니다.</p>
      <div className="flex gap-2">
        <input className="input min-h-10 flex-1" placeholder="제목·요청·폴더로 찾기" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <button className="btn min-h-10 text-xs" onClick={load}>
          새로고침
        </button>
      </div>
      {convs === null && !error && <p className="text-muted">불러오는 중…</p>}
      {convs && shown.length === 0 && <p className="text-muted">대화가 없습니다.</p>}
      <ul className="max-h-80 space-y-1 overflow-y-auto">
        {shown.map((c) => (
          <li key={`${c.agent}:${c.id}`}>
            <button
              className={`w-full rounded border px-2 py-2 text-left ${picked?.id === c.id ? "border-accent bg-accent/10" : "border-border"}`}
              onClick={() => {
                setPicked(c);
                setBrief(null);
                setHistory(null);
                setDone(null);
                setTarget(c.agent);
              }}
            >
              <div className="flex items-center gap-2">
                <span className="rounded border border-border px-1 text-[11px] text-muted">{AGENT[c.agent]}</span>
                <span className="truncate font-medium">{c.title || c.firstPrompt || c.id}</span>
                {c.model && (
                  <span className="shrink-0 text-[11px] text-muted">
                    {c.model.replace(/^claude-/, "")}
                    {c.effort ? ` · ${c.effort}` : ""}
                  </span>
                )}
                <span className="ml-auto shrink-0 text-[11px] text-muted">{fmtTime(c.updatedAt)}</span>
              </div>
              {c.lastPrompt && c.lastPrompt !== c.title && <div className="mt-0.5 truncate text-xs text-muted">마지막 요청: {c.lastPrompt}</div>}
              <div className="truncate font-mono text-[11px] text-muted">{c.cwd}</div>
            </button>
          </li>
        ))}
      </ul>
      {picked && (
        <div className="space-y-2 rounded border border-border p-2">
          <div className="text-xs">
            <b>{picked.title || picked.id}</b> 을(를) 이어받을 AI
          </div>
          <div className="flex flex-wrap gap-1">
            {TARGETS.map((t) => (
              <button key={t.id} className={`btn min-h-9 text-xs ${target === t.id ? "border-accent text-accent" : ""}`} onClick={() => setTarget(t.id)}>
                {t.label}
              </button>
            ))}
          </div>
          <input className="input min-h-10 w-full" placeholder="덧붙일 말 (예: 테스트까지 끝내)" value={note} maxLength={400} onChange={(e) => setNote(e.target.value)} />
          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={worktree} onChange={(e) => setWorktree(e.target.checked)} />
            따로 작업 공간(worktree)에서
          </label>
          <label className="flex items-start gap-2 text-xs">
            <input type="checkbox" className="mt-0.5" checked={keepDepth} onChange={(e) => setKeepDepth(e.target.checked)} />
            <span>
              같은 깊이로 이어받기
              <span className="block text-muted">
                {picked.model ? `앞선 AI(${picked.model}${picked.effort ? `, ${picked.effort}` : ""})와 같은 수준의 모델과 생각 깊이로 시작하고, 따르던 계획과 판단 이유를 문서에 넣습니다.` : "앞선 AI의 모델을 알 수 없어 계획과 판단 이유만 넣습니다."}
              </span>
            </span>
          </label>
          <div className="flex gap-2">
            <button className="btn btn-primary min-h-10 flex-1" disabled={busy} onClick={() => void go(false)}>
              {busy ? "준비하는 중…" : "이어받아 시작"}
            </button>
            <button className="btn min-h-10 text-xs" disabled={busy} onClick={() => void showHistory()}>
              내역 보기
            </button>
            <button className="btn min-h-10 text-xs" disabled={busy} onClick={() => void go(true)}>
              정리 문서 보기
            </button>
          </div>
        </div>
      )}
      {done && <p className="text-ok">{done}</p>}
      {error && <p className="text-danger">{error}</p>}
      {history !== null && picked && <HistoryList turns={history} agent={AGENT[picked.agent]} onClose={() => setHistory(null)} />}
      {brief !== null && <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded border border-border p-2 text-[11px]">{brief}</pre>}
    </div>
  );
}

/** A conversation as it went: requests, answers, and what the tools touched (folded into one line each). */
function HistoryList({ turns, agent, onClose }: { turns: Turn[]; agent: string; onClose: () => void }) {
  const [tools, setTools] = useState(true);
  const shown = tools ? turns : turns.filter((t) => t.role !== "tool");
  const counts = { user: turns.filter((t) => t.role === "user").length, files: new Set(turns.filter((t) => t.file).map((t) => t.file)).size, cmds: turns.filter((t) => t.cmd).length };
  return (
    <div className="space-y-2 rounded border border-border p-2">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <b>내역</b>
        <span className="text-muted">
          요청 {counts.user} · 바꾼 파일 {counts.files} · 명령 {counts.cmds} · 전체 {turns.length}
        </span>
        <label className="ml-auto flex items-center gap-1">
          <input type="checkbox" checked={tools} onChange={(e) => setTools(e.target.checked)} />
          도구 사용도
        </label>
        <button className="btn min-h-8 text-xs" onClick={onClose}>
          닫기
        </button>
      </div>
      <ol className="max-h-[32rem] space-y-1 overflow-y-auto">
        {shown.map((t, i) =>
          t.role === "tool" ? (
            <li key={i} className="truncate font-mono text-[11px] text-muted">
              · {t.text}
              {t.file ? ` ${t.file}` : ""}
              {t.cmd ? ` $ ${t.cmd}` : ""}
            </li>
          ) : (
            <li key={i} className={`rounded px-2 py-1 ${t.role === "user" ? "bg-accent/10" : t.role === "summary" ? "border border-dashed border-border" : ""}`}>
              <div className="text-[11px] text-muted">{t.role === "user" ? "사람" : t.role === "summary" ? "앞선 대화 요약" : agent}</div>
              <div className="whitespace-pre-wrap break-words text-xs">{t.text}</div>
            </li>
          ),
        )}
      </ol>
    </div>
  );
}
