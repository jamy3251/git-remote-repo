"use client";

import { useDraft } from "@/lib/use-draft";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { CrewBoard, CrewMember, CrewRecord, CrewRole, CrewTask, CrewTier } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { shortPath } from "./labels";

type Member = CrewMember & { record: CrewRecord[] };
type Load = { state: "loading" } | { state: "ready"; boards: CrewBoard[]; members: Member[] } | { state: "error"; message: string };

const ROLE: Record<CrewRole, string> = { code: "코드", test: "테스트", review: "검토", research: "조사", plan: "계획", docs: "문서", summarize: "요약", triage: "분류" };
const WRITE_ROLES = new Set<CrewRole>(["code", "test", "docs"]);
const TIER: Record<CrewTier, string> = { free: "무료", low: "싼", mid: "중간", high: "강함" };
const STATUS: Record<CrewTask["status"], { text: string; cls: string }> = {
  todo: { text: "대기", cls: "text-muted" },
  running: { text: "진행", cls: "text-accent" },
  paste: { text: "붙여넣기", cls: "text-warn" },
  done: { text: "끝", cls: "text-ok" },
  failed: { text: "실패", cls: "text-danger" },
  skipped: { text: "건너뜀", cls: "text-muted" },
};
const usd = (n: number) => `$${n < 0.1 ? n.toFixed(3) : n.toFixed(2)}`;

/**
 * The crew: one goal split into tasks, each routed to the AI best placed and cheapest for its role
 * (Claude, Codex, a local model, a web LLM by paste, or any MCP tool), sharing one board.
 */
/** liveOnly: shown while watching, only when some board still has work left (starting one belongs to step 2). */
export function CrewView({ runner, className = "", liveOnly = false }: { runner: RunnerApi; className?: string; liveOnly?: boolean }) {
  const { settings, status, info, sessions, worklog } = runner;
  const open = status === "open" && info?.demo !== true;
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [reload, setReload] = useState(0);
  const [pick, setPick] = useState<string | null>(null);
  const [newGoal, setNewGoal] = useState(false);
  const tick = worklog.length + sessions.filter((s) => s.status === "running").length * 100;

  useEffect(() => {
    if (!open) return;
    let stale = false;
    const read = () =>
      runnerFetch<{ boards: CrewBoard[]; members: Member[] }>(settings, "/crew")
        .then((r) => !stale && setLoad({ state: "ready", boards: r.boards, members: r.members }))
        .catch((e: Error) => !stale && setLoad({ state: "error", message: e.message }));
    void read();
    const t = setInterval(read, 4000);
    return () => {
      stale = true;
      clearInterval(t);
    };
  }, [open, settings, tick, reload]);

  const refresh = useCallback(() => setReload((n) => n + 1), []);
  const folders = useMemo(() => [...new Set([...sessions.map((s) => s.cwd), ...worklog.map((e) => e.worktree?.original ?? e.cwd)])].slice(0, 12), [sessions, worklog]);
  if (!open) return null;
  const all = load.state === "ready" ? load.boards : null;
  const boards = liveOnly ? (all?.filter(boardLive) ?? null) : all;
  if (liveOnly && !boards?.length) return null;
  const members = load.state === "ready" ? load.members : [];
  const current = boards?.find((b) => b.root === pick) ?? boards?.[0] ?? null;

  return (
    <section className={`card ${className}`}>
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-3 py-2.5">
        <h2 className="text-sm font-medium">작업반</h2>
        <span className="text-xs text-muted">목표를 나눠 역할마다 맞는 AI 중 가장 싼 쪽이 맡습니다. 모두 같은 작업판을 봅니다.</span>
        {boards && boards.length > 1 && (
          <select className="input ml-auto min-h-9 w-auto max-w-[50%] text-xs" value={current?.root ?? ""} onChange={(e) => setPick(e.target.value)}>
            {boards.map((b) => (
              <option key={b.root} value={b.root}>
                {b.name}
              </option>
            ))}
          </select>
        )}
      </header>
      {load.state === "loading" && <p className="px-3 py-6 text-center text-sm text-muted">읽는 중…</p>}
      {load.state === "error" && <p className="px-3 py-6 text-center text-sm text-danger">작업반을 읽지 못했습니다: {load.message}</p>}
      {boards && !liveOnly && (!current || newGoal) && <PlanForm runner={runner} folders={current ? [current.root, ...folders] : folders} onDone={() => (setNewGoal(false), refresh())} onCancel={current ? () => setNewGoal(false) : undefined} />}
      {current && !newGoal && <Board key={current.root} b={current} members={members} runner={runner} onChanged={refresh} onNewGoal={() => setNewGoal(true)} />}
      {members.length > 0 && <Roster members={members} />}
    </section>
  );
}

function PlanForm({ runner, folders, onDone, onCancel }: { runner: RunnerApi; folders: string[]; onDone: () => void; onCancel?: () => void }) {
  const [cwd, setCwd] = useState("");
  const [goal, setGoal] = useDraft("crew:goal");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const root = cwd || folders[0] || "";
  async function plan() {
    setBusy(true);
    setErr(null);
    try {
      await runnerFetch(runner.settings, "/crew/plan", { method: "POST", body: JSON.stringify({ root, goal }) });
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2 px-3 py-3">
      <input className="input min-h-10 w-full font-mono text-xs" list="crew-folders" value={root} onChange={(e) => setCwd(e.target.value)} placeholder="프로젝트 폴더" aria-label="프로젝트 폴더" />
      <datalist id="crew-folders">
        {[...new Set(folders)].map((f) => (
          <option key={f} value={f} />
        ))}
      </datalist>
      <textarea className="input min-h-20 w-full text-sm" value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="목표. 예: 환불 API에 회차 제한을 넣고 테스트와 사용 문서까지" aria-label="목표" />
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn btn-primary min-h-10 text-xs" disabled={busy || !root.trim() || !goal.trim()} onClick={() => void plan()}>
          {busy ? "보내는 중…" : "나눠서 맡기기"}
        </button>
        {onCancel && (
          <button className="btn min-h-10 text-xs" onClick={onCancel}>
            취소
          </button>
        )}
        <span className="text-[11px] text-muted">판단 엔진이 작업으로 나누고(1분쯤), 위험한 코드 뒤에는 다른 회사 AI의 검토가 붙습니다.</span>
      </div>
      {err && <p className="text-xs text-danger">{err}</p>}
    </div>
  );
}

function Board({ b, members, runner, onChanged, onNewGoal }: { b: CrewBoard; members: Member[]; runner: RunnerApi; onChanged: () => void; onNewGoal: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [packets, setPackets] = useState<Record<string, string>>({});

  async function call(key: string, route: string, body: Record<string, unknown> = {}) {
    setBusy(key);
    setErr(null);
    try {
      const r = await runnerFetch<{ packet?: { taskId: string; text: string } | null; packets?: Array<{ taskId: string; text: string }> }>(runner.settings, route, { method: "POST", body: JSON.stringify({ root: b.root, ...body }) });
      const got = [...(r.packet ? [r.packet] : []), ...(r.packets ?? [])];
      if (got.length) setPackets((p) => ({ ...p, ...Object.fromEntries(got.map((x) => [x.taskId, x.text])) }));
      onChanged();
      return true;
    } catch (e) {
      setErr((e as Error).message);
      return false;
    } finally {
      setBusy(null);
    }
  }

  const name = (id: string | null) => members.find((m) => m.id === id)?.name ?? id ?? "담당 없음";
  const running = b.tasks.some((t) => t.status === "running");
  const saved = b.estTopUsd > 0 ? Math.max(0, Math.round((1 - b.estUsd / b.estTopUsd) * 100)) : 0;
  const doneCount = b.tasks.filter((t) => t.status === "done" || t.status === "skipped").length;

  if (b.planning && !b.goal) return <p className="px-3 py-6 text-center text-sm text-muted">반장이 목표를 작업으로 나누는 중…</p>;
  return (
    <div className="divide-y divide-border/70">
      <div className="px-3 py-2.5">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-sm font-medium">{b.name}</span>
          <span className="truncate font-mono text-[11px] text-muted">{shortPath(b.root, 40)}</span>
          <button className="btn ml-auto min-h-9 text-xs" disabled={running || b.planning} onClick={onNewGoal}>
            새 목표
          </button>
        </div>
        <p className="mt-1 text-[13px]">{b.goal}</p>
        <div className="mt-1.5 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs">
          <span>
            진행 {doneCount}/{b.tasks.length}
          </span>
          <span>
            추정 <span className="font-medium">{usd(b.estUsd)}</span>
            {b.estTopUsd > b.estUsd && (
              <span className="text-muted">
                {" "}
                · 모두 강한 모델이면 {usd(b.estTopUsd)} ({saved}% 적게)
              </span>
            )}
          </span>
          {b.spentUsd > 0 && <span className="text-muted">쓴 비용 {usd(b.spentUsd)}</span>}
          {b.ready.length > 0 && (
            <button className="btn btn-primary ml-auto min-h-9 text-xs" disabled={busy !== null} onClick={() => void call("all", "/crew/start-ready")}>
              {busy === "all" ? "시작하는 중…" : `차례 온 작업 ${b.ready.length}개 시작`}
            </button>
          )}
        </div>
        {b.planning && <p className="mt-1 text-xs text-muted">새 목표를 나누는 중…</p>}
        {b.error && <p className="mt-1 text-xs text-danger">{b.error}</p>}
        {err && <p className="mt-1 text-xs text-danger">{err}</p>}
      </div>
      <ol>
        {b.tasks.map((t, i) => (
          <TaskRow
            key={t.id}
            t={t}
            index={i}
            b={b}
            members={members}
            name={name}
            busy={busy}
            packet={packets[t.id]}
            call={call}
            loadPacket={() =>
              runnerFetch<{ packet: { taskId: string; text: string } }>(runner.settings, `/crew/tasks/${t.id}/packet`, { method: "POST", body: JSON.stringify({ root: b.root }) })
                .then((r) => setPackets((p) => ({ ...p, [t.id]: r.packet.text })))
                .catch((e: Error) => setErr(e.message))
            }
          />
        ))}
      </ol>
    </div>
  );
}

function TaskRow(props: {
  t: CrewTask;
  index: number;
  b: CrewBoard;
  members: Member[];
  name: (id: string | null) => string;
  busy: string | null;
  packet: string | undefined;
  call: (key: string, route: string, body?: Record<string, unknown>) => Promise<boolean>;
  loadPacket: () => void;
}) {
  const { t, index, b, members, name, busy, packet, call, loadPacket } = props;
  const [open, setOpen] = useState(false);
  const [paste, setPaste] = useState("");
  const [note, setNote] = useState("");
  const [copied, setCopied] = useState(false);
  const ready = b.ready.includes(t.id);
  const able = members.filter((m) => m.available && m.roles.includes(t.role) && (!WRITE_ROLES.has(t.role) || m.writes));
  const depNames = t.deps.map((d) => b.tasks.findIndex((x) => x.id === d) + 1).filter((n) => n > 0);
  const route = (a: string) => `/crew/tasks/${t.id}/${a}`;
  const assignee = members.find((m) => m.id === (t.by ?? t.assignee));
  const showPacket = t.status === "paste" && packet === undefined;

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* the text is selectable below */
    }
  }

  return (
    <li className={`px-3 py-2.5 ${ready ? "bg-accent/5" : ""} ${t.status === "failed" ? "bg-danger/5" : ""}`}>
      <div className="flex items-baseline gap-2">
        <span className="w-4 shrink-0 text-right text-[11px] text-muted">{index + 1}</span>
        <span className={`w-12 shrink-0 text-[11px] ${STATUS[t.status].cls}`}>{ready ? "차례" : STATUS[t.status].text}</span>
        <button className="min-w-0 flex-1 text-left text-[13px]" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          <span className="mr-1.5 rounded border border-border px-1 text-[11px] text-muted">{ROLE[t.role]}</span>
          <span className={t.status === "skipped" ? "text-muted line-through" : ""}>{t.title}</span>
          {t.risk === "high" && <span className="ml-1 text-[11px] text-warn">위험</span>}
          {t.auto && <span className="ml-1 text-[11px] text-muted">자동 추가</span>}
        </button>
        <span className="shrink-0 text-right text-[11px] text-muted">
          {name(t.by ?? t.assignee)}
          {assignee && <span> · {TIER[assignee.tier]}</span>}
          <span> · {t.costUsd !== null ? usd(t.costUsd) : `~${usd(t.estUsd)}`}</span>
        </span>
      </div>
      <div className="ml-[4.5rem] mt-0.5 text-[11px] text-muted">
        {t.why}
        {depNames.length > 0 && <span> · {depNames.join(", ")}번 뒤</span>}
      </div>
      {t.result && !open && <p className="ml-[4.5rem] mt-1 line-clamp-2 text-xs">{t.result}</p>}

      {(ready || t.status === "failed" || t.status === "todo") && (
        <div className="ml-[4.5rem] mt-1.5 flex flex-wrap items-center gap-2">
          {ready && (
            <button className="btn btn-primary min-h-9 text-xs" disabled={busy !== null} onClick={() => void call(`start-${t.id}`, route("start"))}>
              {busy === `start-${t.id}` ? "시작하는 중…" : assignee?.kind === "web" ? "꾸러미 만들기" : "시작"}
            </button>
          )}
          {t.status === "todo" && able.length > 1 && (
            <select className="input min-h-9 w-auto text-xs" value={t.assignee ?? ""} disabled={busy !== null} onChange={(e) => void call(`assign-${t.id}`, route("assign"), { member: e.target.value })} aria-label="담당 바꾸기">
              {able.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} ({TIER[m.tier]})
                </option>
              ))}
            </select>
          )}
          {t.status === "failed" && (
            <button className="btn min-h-9 text-xs" disabled={busy !== null} onClick={() => void call(`retry-${t.id}`, route("retry"))}>
              {t.role === "review" ? "검토 의견대로 고치기" : t.role === "test" ? "실패한 테스트대로 고치기" : "다시 하기"}
            </button>
          )}
          {(t.status === "todo" || t.status === "failed") && (
            <button className="btn min-h-9 text-xs" disabled={busy !== null} onClick={() => void call(`skip-${t.id}`, route("skip"))}>
              건너뛰기
            </button>
          )}
        </div>
      )}

      {t.status === "paste" && (
        <div className="ml-[4.5rem] mt-2 space-y-2">
          {showPacket ? (
            <button className="btn min-h-9 text-xs" onClick={loadPacket}>
              꾸러미 다시 보기
            </button>
          ) : (
            <>
              <p className="text-xs">아래 꾸러미를 웹 LLM(ChatGPT, Claude, Gemini) 새 대화에 붙여 넣고, 받은 답을 그 아래 칸에 붙여 넣으세요.</p>
              <div className="flex gap-2">
                <button className="btn min-h-9 text-xs" onClick={() => void copy(packet ?? "")}>
                  {copied ? "복사함" : "꾸러미 복사"}
                </button>
              </div>
              <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded border border-border bg-background p-2 text-[11px] leading-snug">{packet}</pre>
            </>
          )}
          <textarea className="input min-h-20 w-full text-xs" value={paste} onChange={(e) => setPaste(e.target.value)} placeholder="웹 LLM의 답" aria-label="웹 LLM의 답" />
          <button className="btn btn-primary min-h-9 text-xs" disabled={busy !== null || !paste.trim()} onClick={() => void call(`paste-${t.id}`, route("paste"), { text: paste }).then((ok) => ok && setPaste(""))}>
            답 넣기
          </button>
        </div>
      )}

      {open && (
        <div className="ml-[4.5rem] mt-2 space-y-2 text-xs">
          <p className="whitespace-pre-wrap text-foreground/90">{t.detail}</p>
          {t.done && <p>완료 기준: {t.done}</p>}
          {t.allow && t.allow.length > 0 && (
            <p>
              실행 허용:{" "}
              {t.allow.map((c) => (
                <code key={c} className="mr-1 rounded border border-border bg-background px-1 font-mono text-[11px]">
                  {c}
                </code>
              ))}
            </p>
          )}
          {t.result && <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded border border-border bg-background p-2 text-[12px] leading-snug">{t.result}</pre>}
          {t.notes.length > 0 && (
            <ul className="space-y-0.5">
              {t.notes.map((n, i) => (
                <li key={i}>
                  <span className="text-muted">{n.who}</span> {n.text}
                </li>
              ))}
            </ul>
          )}
          <div className="flex gap-2">
            <input className="input min-h-9 min-w-0 flex-1 text-xs" value={note} onChange={(e) => setNote(e.target.value)} placeholder="이 작업에 메모 남기기(다음 담당 AI도 봄)" aria-label="메모" />
            <button className="btn min-h-9 text-xs" disabled={busy !== null || !note.trim()} onClick={() => void call(`note-${t.id}`, route("note"), { text: note }).then((ok) => ok && setNote(""))}>
              남기기
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

function Roster({ members }: { members: Member[] }) {
  return (
    <details className="border-t border-border px-3 py-2">
      <summary className="cursor-pointer text-xs text-muted">
        참여자 {members.filter((m) => m.available).length}/{members.length} · MCP 도구도 참여 가능
      </summary>
      <ul className="mt-2 space-y-1.5">
        {members.map((m) => {
          const good = m.record.filter((r) => r.done > 0).map((r) => `${ROLE[r.role]} ${r.done}/${r.done + r.failed}`);
          return (
            <li key={m.id} className={`text-xs ${m.available ? "" : "text-muted"}`}>
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-medium">{m.name}</span>
                <span className="text-[11px] text-muted">
                  {TIER[m.tier]} · {m.writes ? "파일 수정" : "읽기만"} · {m.roles.map((r) => ROLE[r]).join(", ")}
                </span>
              </div>
              <div className="text-[11px] text-muted">
                {m.available ? m.note : `쓸 수 없음: ${m.note}`}
                {good.length > 0 && <span> · 해낸 일: {good.join(", ")}</span>}
              </div>
            </li>
          );
        })}
      </ul>
      <p className="mt-2 text-[11px] text-muted">
        Claude Desktop·Cursor·Gemini CLI 같은 MCP 도구는 <code className="font-mono">node runner/bin/devhub-mcp.mjs</code>를 MCP 서버로 등록하면 이 작업판을 보고, 차례가 온 작업을 맡고, 결과를 남깁니다. claude.ai·ChatGPT 같은 웹 AI는 &quot;원격 접속&quot;의 웹 AI 연결 주소로 들어옵니다.
      </p>
    </details>
  );
}

/** Work is still under way on this board: being split, or a task neither finished nor skipped. */
function boardLive(b: CrewBoard): boolean {
  return b.planning || b.tasks.some((t) => t.status !== "done" && t.status !== "skipped");
}
