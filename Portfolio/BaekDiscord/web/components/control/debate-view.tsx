"use client";

import { useEffect, useState } from "react";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { fmtTime } from "./labels";
import { AgendaForm, type Draft } from "./agenda-view";

type Kind = "claude" | "codex" | "local" | "web" | "person";
interface Debater {
  id: string;
  kind: Kind;
  label: string;
  model?: string | null;
}
interface Turn {
  round: number;
  who: string;
  text: string;
  at: number;
  error?: boolean;
}
interface Debate {
  id: string;
  topic: string;
  cwd: string;
  participants: Debater[];
  rounds: number;
  moderator: string;
  state: "running" | "waiting-web" | "done" | "stopped" | "error";
  round: number;
  turns: Turn[];
  says?: Array<{ who: string; text: string; at: number; round: number }>;
  verdict: string | null;
  createdAt: number;
  error?: string | null;
}

const KINDS: Array<{ kind: Kind; label: string; hint: string }> = [
  { kind: "claude", label: "Claude", hint: "claude -p, 코드 읽기만" },
  { kind: "codex", label: "Codex", hint: "codex exec, 읽기 전용" },
  { kind: "local", label: "로컬 모델", hint: "Ollama·LM Studio" },
  { kind: "web", label: "웹 AI", hint: "ChatGPT·Claude 웹: MCP 또는 붙여넣기" },
  { kind: "person", label: "사람", hint: "이름을 적으면 그 사람의 답을 기다림" },
];
const STATE: Record<Debate["state"], { text: string; cls: string }> = {
  running: { text: "진행 중", cls: "text-accent" },
  "waiting-web": { text: "답 기다림", cls: "text-warn" },
  done: { text: "끝", cls: "text-ok" },
  stopped: { text: "멈춤", cls: "text-muted" },
  error: { text: "오류", cls: "text-danger" },
};

/**
 * The debate room (runner/src/debate.ts): Claude, Codex, a local model and web AIs answer a question,
 * critique each other round by round, and a moderator writes the conclusion, which a session can apply.
 */
/** liveOnly: shown while watching, only while a debate is running or waiting (starting one belongs to step 1). */
export function DebateView({ runner, onStarted, liveOnly = false, startOpen = false }: { runner: RunnerApi; onStarted?: () => void; liveOnly?: boolean; startOpen?: boolean }) {
  const { settings, status, info } = runner;
  const open = status === "open" && info?.demo !== true;
  const [debates, setDebates] = useState<Debate[]>([]);
  const [local, setLocal] = useState<{ model: string } | null>(null);
  const [tick, setTick] = useState(0);
  const [creating, setCreating] = useState(startOpen);
  const [topic, setTopic] = useState("");
  const [cwd, setCwd] = useState("");
  const [picked, setPicked] = useState<Array<{ kind: Kind; model: string }>>([{ kind: "claude", model: "" }, { kind: "codex", model: "" }]);
  const [rounds, setRounds] = useState(2);
  const [openId, setOpenId] = useState<string | null>(null);
  const [paste, setPaste] = useState("");
  const [mine, setMine] = useState("");
  const [agenda, setAgenda] = useState<{ cwd: string; draft: Draft } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const live = debates.some((d) => d.state === "running" || d.state === "waiting-web");
  useEffect(() => {
    if (!open) return;
    let stale = false;
    runnerFetch<{ debates: Debate[]; local: { model: string } | null }>(settings, "/debates")
      .then((r) => {
        if (stale) return;
        setDebates(r.debates);
        setLocal(r.local);
      })
      .catch(() => {});
    // while a debate runs, its answers show up as they come
    const t = live ? setTimeout(() => setTick((n) => n + 1), 3000) : null;
    return () => {
      stale = true;
      if (t) clearTimeout(t);
    };
  }, [open, settings, tick, live]);

  if (!open) return null;
  if (liveOnly && !live) return null;

  async function call<T>(path: string, body?: unknown): Promise<T | null> {
    setBusy(true);
    setError(null);
    try {
      const r = await runnerFetch<T>(settings, path, { method: "POST", body: JSON.stringify(body ?? {}) });
      setTick((n) => n + 1);
      return r;
    } catch (e) {
      setError((e as Error).message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function start() {
    const r = await call<{ debate: Debate }>("/debates", { topic, cwd: cwd.trim() || undefined, rounds, participants: picked.map((p) => (p.kind === "person" ? { kind: p.kind, label: p.model.trim() } : { kind: p.kind, model: p.model.trim() || undefined })) });
    if (r) {
      setCreating(false);
      setTopic("");
      setOpenId(r.debate.id);
    }
  }

  const shown = debates.find((d) => d.id === openId) ?? null;
  const name = (d: Debate, id: string) => d.participants.find((p) => p.id === id)?.label ?? id;
  const live1 = shown !== null && (shown.state === "waiting-web" || shown.state === "running");
  const seats = shown && live1 ? shown.participants.filter((p) => p.kind === "person" && !shown.turns.some((t) => t.who === p.id && t.round === shown.round)) : [];
  const webWaiting = shown && shown.state === "waiting-web" ? shown.participants.filter((p) => p.kind === "web" && !shown.turns.some((t) => t.who === p.id && t.round === shown.round)) : [];

  return (
    <section className="card p-3 text-sm">
      <div className="flex items-center gap-2">
        <h2 className="font-medium">토론방</h2>
        <span className="truncate text-xs text-muted">CLI·로컬 모델·웹 AI가 함께 토론하고 결론을 개선</span>
        {!liveOnly && (
          <button className="btn ml-auto min-h-9 text-xs" onClick={() => setCreating(!creating)}>
            {creating ? "닫기" : "새 토론"}
          </button>
        )}
      </div>

      {creating && (
        <div className="mt-3 space-y-2 rounded border border-border p-2">
          <textarea className="input min-h-24 w-full" placeholder="주제 (예: 결제 모듈을 큐 기반으로 바꿀까? 코드 보고 판단해 줘)" value={topic} maxLength={8000} onChange={(e) => setTopic(e.target.value)} />
          <input className="input min-h-10 w-full" placeholder="프로젝트 폴더 (예: D:/Projects/my-app, 비우면 러너 기본 폴더)" value={cwd} onChange={(e) => setCwd(e.target.value)} />
          <div className="space-y-1">
            {picked.map((p, i) => (
              <div key={i} className="flex gap-1">
                <select
                  className="input min-h-9 flex-1"
                  value={p.kind}
                  onChange={(e) => setPicked(picked.map((x, j) => (j === i ? { ...x, kind: e.target.value as Kind } : x)))}
                >
                  {KINDS.map((k) => (
                    <option key={k.kind} value={k.kind}>
                      {k.label} — {k.hint}
                    </option>
                  ))}
                </select>
                {p.kind !== "web" && (
                  <input className="input min-h-9 w-28" placeholder={p.kind === "person" ? "이름" : p.kind === "local" ? (local?.model ?? "모델") : "모델(선택)"} value={p.model} onChange={(e) => setPicked(picked.map((x, j) => (j === i ? { ...x, model: e.target.value } : x)))} />
                )}
                <button className="btn min-h-9 text-xs" disabled={picked.length <= 2} onClick={() => setPicked(picked.filter((_, j) => j !== i))}>
                  빼기
                </button>
              </div>
            ))}
            {picked.length < 6 && (
              <button className="btn min-h-9 text-xs" onClick={() => setPicked([...picked, { kind: local ? "local" : "web", model: "" }])}>
                참여자 더하기
              </button>
            )}
            {!local && picked.some((p) => p.kind === "local") && <p className="text-xs text-warn">로컬 모델 서버가 안 보입니다. Ollama(11434)나 LM Studio(1234)를 켜세요.</p>}
          </div>
          <label className="flex items-center gap-2 text-xs">
            <span className="shrink-0">라운드</span>
            <select className="input min-h-9 w-16 shrink-0" value={rounds} onChange={(e) => setRounds(Number(e.target.value))}>
              {[1, 2, 3, 4].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            <span className="text-muted">1라운드는 각자 답, 다음부터 서로 반박하며 고침, 끝에 정리</span>
          </label>
          <button className="btn btn-primary min-h-10 w-full" disabled={busy || !topic.trim() || picked.some((p) => p.kind === "person" && !p.model.trim())} onClick={() => void start()}>
            토론 시작
          </button>
        </div>
      )}

      {debates.length > 0 && (
        <ul className="mt-3 space-y-1">
          {debates.slice(0, 10).map((d) => (
            <li key={d.id}>
              <button className={`w-full rounded border px-2 py-1.5 text-left ${openId === d.id ? "border-accent" : "border-border"}`} onClick={() => setOpenId(openId === d.id ? null : d.id)}>
                <div className="flex items-center gap-2">
                  <span className={`text-xs ${STATE[d.state].cls}`}>{STATE[d.state].text}</span>
                  <span className="truncate">{d.topic.split("\n")[0]}</span>
                  <span className="ml-auto shrink-0 text-[11px] text-muted">
                    {d.round}/{d.rounds} · {fmtTime(d.createdAt)}
                  </span>
                </div>
                <div className="truncate text-[11px] text-muted">{d.participants.map((p) => p.label).join(" · ")}</div>
              </button>
            </li>
          ))}
        </ul>
      )}

      {shown && (
        <div className="mt-3 space-y-2">
          {webWaiting.length > 0 && (
            <div className="space-y-1 rounded border border-warn/60 p-2 text-xs">
              <p>
                {webWaiting.map((p) => p.label).join(", ")}의 {shown.round}라운드 답을 기다립니다. 웹 AI에 DevHub MCP를 연결했다면 &quot;토론 {shown.id}에 답해 줘&quot;라고 하면 되고, 아니면 아래 질문을 웹 AI에 붙여 넣은 뒤 답을 여기 붙여 넣으세요.
              </p>
              <button className="btn min-h-8 text-xs" onClick={async () => {
                try {
                  const r = await runnerFetch<{ prompt: string | null }>(settings, `/debates/${shown.id}/prompt`);
                  if (r.prompt) {
                    await navigator.clipboard.writeText(r.prompt);
                    setNote("질문을 복사했습니다");
                  }
                } catch (e) {
                  setError((e as Error).message);
                }
              }}>
                질문 복사
              </button>
              <textarea className="input min-h-20 w-full" placeholder="웹 AI의 답 붙여넣기" value={paste} onChange={(e) => setPaste(e.target.value)} />
              <button className="btn min-h-9 text-xs" disabled={busy || !paste.trim()} onClick={async () => {
                if (await call(`/debates/${shown.id}/post`, { text: paste, round: shown.round })) setPaste("");
              }}>
                답 올리기
              </button>
            </div>
          )}
          {live1 && (
            <div className="space-y-2 rounded border border-border p-2 text-xs">
              {seats.length > 0 && (
                <p>
                  {seats.map((p) => p.label).join(", ")}의 {shown.round}라운드 답을 기다립니다. 본인 계정으로 접속해 답하면 자기 자리에 올라갑니다.
                </p>
              )}
              <textarea className="input min-h-16 w-full" aria-label="내 말" placeholder="토론에 하고 싶은 말" value={mine} onChange={(e) => setMine(e.target.value)} />
              <div className="flex flex-wrap gap-2">
                {seats.map((p) => (
                  <button
                    key={p.id}
                    className="btn btn-primary min-h-9 text-xs"
                    disabled={busy || !mine.trim()}
                    onClick={async () => {
                      if (await call(`/debates/${shown.id}/post`, { text: mine, as: p.id, round: shown.round })) setMine("");
                    }}
                  >
                    {p.label}의 답으로 올리기
                  </button>
                ))}
                <button
                  className="btn min-h-9 text-xs"
                  disabled={busy || !mine.trim()}
                  onClick={async () => {
                    if (await call(`/debates/${shown.id}/say`, { text: mine })) setMine("");
                  }}
                >
                  끼어들어 한마디
                </button>
              </div>
            </div>
          )}
          {(shown.says ?? []).map((s, i) => (
            <p key={i} className="whitespace-pre-wrap break-words rounded border border-border px-2 py-1 text-xs">
              <span className="font-medium">{s.who}</span> <span className="text-muted">{s.round}라운드 중</span> {s.text}
            </p>
          ))}
          <p className="whitespace-pre-wrap break-words rounded bg-accent/10 px-2 py-1 text-xs">{shown.topic}</p>
          {Array.from({ length: shown.rounds }, (_, i) => i + 1).map((r) => {
            const turns = shown.turns.filter((t) => t.round === r);
            if (!turns.length) return null;
            return (
              <div key={r}>
                <div className="text-[11px] font-medium text-muted">{r}라운드{r === 1 ? " · 각자 답" : " · 서로 반박하고 고침"}</div>
                <div className="mt-1 grid gap-2 lg:grid-cols-2">
                  {turns.map((t, i) => (
                    <div key={i} className={`rounded border p-2 ${t.error ? "border-danger/50" : "border-border"}`}>
                      <div className="text-[11px] font-medium">{name(shown, t.who)}</div>
                      <div className="mt-1 max-h-72 overflow-y-auto whitespace-pre-wrap break-words text-xs">{t.text}</div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
          {(shown.state === "running" || shown.state === "waiting-web") && (
            <div className="flex items-center gap-2 text-xs text-muted">
              <span className="animate-pulse">{shown.turns.filter((t) => t.round === shown.round).length === shown.participants.length ? "정리하는 중…" : `${shown.round}라운드 답을 모으는 중…`}</span>
              <button className="btn ml-auto min-h-8 text-xs" disabled={busy} onClick={() => void call(`/debates/${shown.id}/stop`)}>
                멈추기
              </button>
            </div>
          )}
          {shown.error && <p className="text-xs text-danger">{shown.error}</p>}
          {shown.verdict && (
            <div className="space-y-2 rounded border border-ok/50 p-2">
              <div className="text-[11px] font-medium">정리 · {name(shown, shown.moderator)}</div>
              <div className="whitespace-pre-wrap break-words text-xs">{shown.verdict}</div>
              {agenda && (
                <AgendaForm
                  runner={runner}
                  cwd={agenda.cwd}
                  people={[]}
                  draft={agenda.draft}
                  onDone={(ok) => {
                    setAgenda(null);
                    if (ok) setNote("안건을 올렸습니다. 정하기 → 방향이 갈려서 같이 고를 때에서 투표하세요");
                  }}
                />
              )}
              <div className="flex flex-wrap gap-1">
                <button
                  className="btn min-h-9 text-xs"
                  disabled={busy}
                  onClick={async () => {
                    const r = await call<{ draft: Draft }>("/agenda/draft", { root: shown.cwd, debate: shown.id });
                    if (r) setAgenda({ cwd: shown.cwd, draft: r.draft });
                  }}
                >
                  갈린 것을 안건으로
                </button>
                {(
                  [
                    ["claude", "Claude Code로 적용"],
                    ["codex", "Codex로 적용"],
                  ] as const
                ).map(([preset, label]) => (
                  <button key={preset} className="btn min-h-9 text-xs" disabled={busy} onClick={async () => {
                    const r = await call<{ session?: { name: string } }>(`/debates/${shown.id}/apply`, { preset, worktree: true });
                    if (r) {
                      setNote(r.session ? `시작했습니다: ${r.session.name} (작업 공간에서)` : "대기열에 넣었습니다");
                      onStarted?.();
                    }
                  }}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
          {!live1 && (
            <div className="flex flex-wrap items-center justify-end gap-2 text-xs text-muted">
              {removing === shown.id ? (
                <>
                  <span className="mr-auto">토론 기록을 지울까요? 되돌릴 수 없습니다. 이미 만든 회의록은 남습니다.</span>
                  <button
                    className="btn min-h-9 text-xs text-danger"
                    disabled={busy}
                    onClick={async () => {
                      if (await call(`/debates/${shown.id}/remove`)) {
                        setRemoving(null);
                        setOpenId(null);
                        setAgenda(null);
                        setNote("토론 기록을 지웠습니다");
                      }
                    }}
                  >
                    지우기
                  </button>
                  {/* last, where "토론 지우기" was: a double click keeps the record */}
                  <button className="btn min-h-9 text-xs" disabled={busy} onClick={() => setRemoving(null)}>
                    그대로 두기
                  </button>
                </>
              ) : (
                <button className="btn min-h-9 text-xs" onClick={() => setRemoving(shown.id)}>
                  토론 지우기
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {note && <p className="mt-2 text-xs text-ok">{note}</p>}
      {error && <p className="mt-2 text-xs text-danger">{error}</p>}
    </section>
  );
}
