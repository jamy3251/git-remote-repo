"use client";

import { useDraft } from "@/lib/use-draft";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CrewBoard, CrewMember, RoomMessage } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { Feed } from "./feed";
import { shortPath } from "./labels";

const WRITE_ROLES = new Set(["code", "test", "docs"]);
const clock = (ts: number) => new Date(ts).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });

/**
 * The conversation tab: the supervisor's chat ("관제") and one room per project with a crew board.
 * In a project room people, the planner and every AI that took a task share one thread; a person
 * approves waiting work from here and can let the room go on by itself.
 */
export function RoomView({ runner, onOpenTerminal, onOpenLog }: { runner: RunnerApi; onOpenTerminal: (id: string) => void; onOpenLog: () => void }) {
  const { settings, status, info, sessions, worklog } = runner;
  const open = status === "open" && info?.demo !== true;
  const [boards, setBoards] = useState<CrewBoard[]>([]);
  const [members, setMembers] = useState<CrewMember[]>([]);
  const [room, setRoom] = useState<string>("관제");
  const [reload, setReload] = useState(0);
  const tick = worklog.length + sessions.filter((s) => s.status === "running").length * 100;

  useEffect(() => {
    if (!open) return;
    let stale = false;
    const read = () =>
      runnerFetch<{ boards: CrewBoard[]; members: CrewMember[] }>(settings, "/crew")
        .then((r) => {
          if (stale) return;
          setBoards(r.boards);
          setMembers(r.members);
        })
        .catch(() => {});
    void read();
    const t = setInterval(read, 3000);
    return () => {
      stale = true;
      clearInterval(t);
    };
  }, [open, settings, tick, reload]);

  const refresh = useCallback(() => setReload((n) => n + 1), []);
  const folders = useMemo(() => [...new Set([...sessions.map((s) => s.cwd), ...worklog.map((e) => e.worktree?.original ?? e.cwd)])].slice(0, 12), [sessions, worklog]);
  const current = boards.find((b) => b.root === room) ?? null;
  const waiting = (b: CrewBoard) => b.ready.length + b.tasks.filter((t) => t.status === "failed").length;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex gap-1.5 overflow-x-auto border-b border-border px-3 py-2" role="tablist" aria-label="대화방">
        <RoomChip active={room === "관제"} onClick={() => setRoom("관제")} label="관제" />
        {boards.map((b) => (
          <RoomChip key={b.root} active={room === b.root} onClick={() => setRoom(b.root)} label={b.name} badge={waiting(b)} busy={b.planning || b.tasks.some((t) => t.status === "running")} />
        ))}
        {open && <RoomChip active={room === "+"} onClick={() => setRoom("+")} label="+ 새 방" />}
      </div>
      <div className="min-h-0 flex-1">
        {room === "관제" && <Feed runner={runner} onOpenTerminal={onOpenTerminal} onOpenLog={onOpenLog} className="h-full" />}
        {room === "+" && <NewRoom runner={runner} folders={folders} onMade={(root) => (refresh(), setRoom(root))} />}
        {current && <ProjectRoom key={current.root} b={current} members={members} runner={runner} onChanged={refresh} />}
        {room !== "관제" && room !== "+" && !current && <p className="p-6 text-center text-sm text-muted">{open ? "이 방을 읽는 중…" : "러너에 연결되면 대화방이 보입니다."}</p>}
      </div>
    </div>
  );
}

function RoomChip({ active, onClick, label, badge, busy }: { active: boolean; onClick: () => void; label: string; badge?: number; busy?: boolean }) {
  return (
    <button role="tab" aria-selected={active} className={`flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm ${active ? "border-accent bg-surface-2 text-foreground" : "border-border text-muted"}`} onClick={onClick}>
      {busy && <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />}
      <span className="max-w-[10rem] truncate">{label}</span>
      {badge ? <span className="min-w-4 rounded-full bg-warn px-1 text-center text-[10px] leading-4 text-black">{badge}</span> : null}
    </button>
  );
}

async function post(runner: RunnerApi, route: string, body: Record<string, unknown>) {
  return runnerFetch<{ board?: CrewBoard; packet?: { taskId: string; text: string } | null }>(runner.settings, route, { method: "POST", body: JSON.stringify(body) });
}

function NewRoom({ runner, folders, onMade }: { runner: RunnerApi; folders: string[]; onMade: (root: string) => void }) {
  const [root, setRoot] = useState(folders[0] ?? "");
  const [text, setText] = useDraft("room:new");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function go() {
    setBusy(true);
    setErr(null);
    try {
      await post(runner, "/crew/say", { root, text });
      onMade(root);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mx-auto max-w-xl space-y-3 p-4">
      <p className="text-sm text-muted">프로젝트 폴더와 목표를 적으면 반장이 작업을 나누고, 역할마다 맞는 AI가 맡아 대화방에서 일합니다.</p>
      <label className="block">
        <span className="label">프로젝트 폴더</span>
        <input className="input min-h-11 font-mono text-xs" list="room-folders" value={root} onChange={(e) => setRoot(e.target.value)} placeholder="D:\Projects\내 앱" />
        <datalist id="room-folders">
          {folders.map((f) => (
            <option key={f} value={f} />
          ))}
        </datalist>
      </label>
      <label className="block">
        <span className="label">목표</span>
        <textarea className="input min-h-24" value={text} onChange={(e) => setText(e.target.value)} placeholder="예: 환불은 한 주문에 2번까지만 되게 하고 테스트까지" />
      </label>
      {err && <p className="text-xs text-danger">{err}</p>}
      <button className="btn btn-primary min-h-11 w-full" disabled={busy || !root.trim() || !text.trim()} onClick={() => void go()}>
        {busy ? "여는 중…" : "방 열고 시작"}
      </button>
    </div>
  );
}

function ProjectRoom({ b, members, runner, onChanged }: { b: CrewBoard; members: CrewMember[]; runner: RunnerApi; onChanged: () => void }) {
  const [text, setText] = useDraft(`room:${b.root}`);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [packet, setPacket] = useState<{ taskId: string; text: string } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const name = (id: string | null) => members.find((m) => m.id === id)?.name ?? id ?? "담당 없음";
  const ready = b.tasks.filter((t) => b.ready.includes(t.id));
  const failed = b.tasks.filter((t) => t.status === "failed");
  const running = b.tasks.filter((t) => t.status === "running");
  const done = b.tasks.filter((t) => t.status === "done").length;
  const live = b.tasks.filter((t) => t.status !== "skipped").length;

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [b.thread.length]);

  async function act(key: string, route: string, body: Record<string, unknown> = {}) {
    setBusy(key);
    setErr(null);
    try {
      const r = await post(runner, route, { root: b.root, ...body });
      if (r.packet) setPacket(r.packet);
      onChanged();
      return true;
    } catch (e) {
      setErr((e as Error).message);
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function send() {
    const t = text.trim();
    if (!t) return;
    if (await act("say", "/crew/say", { text: t })) setText("");
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-3 py-2 text-xs text-muted">
        <span className="min-w-0 flex-1 truncate" title={b.root}>
          {b.goal ? <span className="text-foreground">{b.goal}</span> : "목표 없음"} · {shortPath(b.root)}
        </span>
        {live > 0 && (
          <span>
            {done}/{live} 끝 · ${b.spentUsd.toFixed(2)}
          </span>
        )}
        <label className="flex items-center gap-1.5">
          <input type="checkbox" className="h-4 w-4 accent-accent" checked={b.auto} disabled={busy !== null} onChange={(e) => void act("auto", "/crew/auto", { on: e.target.checked })} />
          <span className={b.auto ? "text-foreground" : ""}>자동 진행</span>
        </label>
      </div>
      <div ref={listRef} className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-3">
        {b.thread.length === 0 && <p className="py-6 text-center text-sm text-muted">아직 대화가 없습니다. 아래에 목표나 할 말을 쓰세요.</p>}
        {b.thread.map((m, i) => (
          <Line key={`${m.at}-${i}`} m={m} />
        ))}
        {b.planning && <p className="text-center text-[11px] text-muted">반장이 목표를 나누는 중…</p>}
        {running.map((t) => (
          <p key={t.id} className="text-center text-[11px] text-muted">
            <span className="mr-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />
            {name(t.by ?? t.assignee)}가 &quot;{t.title}&quot; 하는 중
          </p>
        ))}
        {b.error && <p className="text-center text-xs text-danger">{b.error}</p>}
      </div>
      {(ready.length > 0 || failed.length > 0 || packet) && (
        <div className="space-y-1.5 border-t border-border bg-surface px-3 py-2">
          {ready.map((t) => (
            <div key={t.id} className="flex items-center gap-2 text-sm">
              <span className="min-w-0 flex-1 truncate">
                <span className="text-muted">{name(t.assignee)} · </span>
                {t.title}
                {WRITE_ROLES.has(t.role) && <span className="text-[11px] text-warn"> · 파일 수정</span>}
              </span>
              <button className="btn btn-primary min-h-9 text-xs" disabled={busy !== null} onClick={() => void act(`start-${t.id}`, `/crew/tasks/${t.id}/start`)}>
                승인
              </button>
            </div>
          ))}
          {failed.map((t) => (
            <div key={t.id} className="flex items-center gap-2 text-sm">
              <span className="min-w-0 flex-1 truncate text-danger">
                {t.role === "review" || t.role === "test" ? "고칠 점 있음" : "실패"} · {t.title}
              </span>
              <button className="btn min-h-9 text-xs" disabled={busy !== null} onClick={() => void act(`retry-${t.id}`, `/crew/tasks/${t.id}/retry`)}>
                {t.role === "review" || t.role === "test" ? "고치게 하기" : "다시"}
              </button>
              <button className="btn min-h-9 text-xs" disabled={busy !== null} onClick={() => void act(`skip-${t.id}`, `/crew/tasks/${t.id}/skip`)}>
                넘기기
              </button>
            </div>
          ))}
          {packet && <Packet packet={packet} onDone={() => setPacket(null)} runner={runner} root={b.root} onChanged={onChanged} />}
        </div>
      )}
      {err && <p className="px-3 pt-1 text-xs text-danger">{err}</p>}
      <div className="flex items-end gap-2 border-t border-border px-3 py-2" style={{ paddingBottom: "max(0.5rem, env(safe-area-inset-bottom))" }}>
        <textarea
          className="input min-h-11 flex-1 resize-none text-[15px]"
          rows={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
          placeholder={b.tasks.some((t) => !["done", "skipped"].includes(t.status)) ? "모두에게 한마디 (다음 작업부터 지시에 붙음)" : "다음 목표를 쓰면 반장이 나눕니다"}
          aria-label="대화방에 쓰기"
        />
        <button className="btn btn-primary min-h-11" disabled={busy !== null || !text.trim()} onClick={() => void send()}>
          보내기
        </button>
      </div>
    </div>
  );
}

function Line({ m }: { m: RoomMessage }) {
  if (m.kind === "system") return <p className="whitespace-pre-wrap break-words px-4 text-center text-[11px] text-muted">{m.text}</p>;
  const mine = m.kind === "person";
  const tone = m.verdict === "fail" ? "border border-danger/50" : m.verdict === "pass" ? "border border-ok/50" : "";
  return (
    <div className={`flex ${mine ? "justify-end" : "justify-start"}`}>
      <div className={`max-w-[88%] rounded-2xl px-3.5 py-2 text-[15px] leading-relaxed ${mine ? "rounded-br-md bg-accent-strong text-white" : `rounded-bl-md bg-surface-2 ${tone}`}`}>
        {!mine && <div className="mb-0.5 text-[11px] font-medium text-muted">{m.who}</div>}
        <div className="whitespace-pre-wrap break-words">{m.text}</div>
        <div className={`mt-0.5 text-[10px] ${mine ? "text-right text-white/70" : "text-muted"}`}>{clock(m.at)}</div>
      </div>
    </div>
  );
}

function Packet({ packet, onDone, runner, root, onChanged }: { packet: { taskId: string; text: string }; onDone: () => void; runner: RunnerApi; root: string; onChanged: () => void }) {
  const [answer, setAnswer] = useState("");
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-1.5 rounded-md border border-border p-2 text-xs">
      <p className="text-muted">웹 AI(ChatGPT·Claude·Gemini) 새 대화에 이 꾸러미를 붙이고, 받은 답을 아래에 넣으세요.</p>
      <button
        className="btn min-h-9 text-xs"
        onClick={() =>
          void navigator.clipboard.writeText(packet.text).then(
            () => setCopied(true),
            () => {},
          )
        }
      >
        {copied ? "복사됨" : "꾸러미 복사"}
      </button>
      <textarea className="input min-h-16 text-xs" value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder="받은 답 붙여 넣기" />
      <button className="btn btn-primary min-h-9 text-xs" disabled={!answer.trim()} onClick={() => void post(runner, `/crew/tasks/${packet.taskId}/paste`, { root, text: answer }).then(() => (onDone(), onChanged()))}>
        답 넣기
      </button>
    </div>
  );
}
