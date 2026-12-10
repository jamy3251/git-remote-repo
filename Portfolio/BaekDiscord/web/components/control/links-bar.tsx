"use client";

import { useMemo, useState } from "react";
import type { SessionInfo, SessionLink } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { fmtTime, sessionTitle } from "./labels";

const TURNS = [2, 4, 6, 10, 20];
const STATUS: Record<SessionLink["status"], { text: string; cls: string }> = {
  on: { text: "이어짐", cls: "border-accent/50 text-accent" },
  paused: { text: "멈춤", cls: "border-warn/60 text-warn" },
  ended: { text: "끝", cls: "border-border text-muted" },
};
const VIA: Record<SessionLink["log"][number]["via"], string> = {
  hook: "",
  file: "",
  screen: "화면에서 읽음",
};

/** Only a live conversation with an AI can be one end of a link. */
const canLink = (s: SessionInfo) =>
  s.status === "running" &&
  s.interactive &&
  (s.agent === "claude" || s.agent === "codex") &&
  !s.tags.includes("review");

/**
 * Links between AI conversations: the answer of one becomes the next message of the other the
 * moment it ends. The list arrives over the socket, so every answer shows up here as it is passed.
 */
export function LinksBar({
  runner,
  onOpenTerminal,
}: {
  runner: RunnerApi;
  onOpenTerminal?: (id: string) => void;
}) {
  const { settings, status, info, sessions, links } = runner;
  const open = status === "open" && info?.demo !== true;
  const able = useMemo(() => sessions.filter(canLink), [sessions]);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [both, setBoth] = useState(true);
  const [maxTurns, setMaxTurns] = useState(6);
  const [note, setNote] = useState("");
  const [sendLast, setSendLast] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [room, setRoom] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);

  if (!open || (links.length === 0 && able.length < 2)) return null;

  const a = able.find((s) => s.id === from) ?? able[0];
  const b =
    able.find((s) => s.id === to && s.id !== a?.id) ??
    able.find((s) => s.id !== a?.id);
  const byId = (id: string) => sessions.find((s) => s.id === id);
  const name = (id: string) => {
    const s = byId(id);
    return s ? sessionTitle(s) : "지워진 세션";
  };

  async function call(path: string, body?: unknown) {
    setBusy(true);
    setError(null);
    try {
      await runnerFetch(settings, path, {
        method: "POST",
        body: JSON.stringify(body ?? {}),
      });
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function join() {
    if (room) {
      const members = picked.filter((id) => able.some((s) => s.id === id));
      if (await call("/links", { members, maxTurns, note, sendLast })) {
        setNote("");
        setPicked([]);
      }
      return;
    }
    if (!a || !b) return;
    if (
      await call("/links", {
        from: a.id,
        to: b.id,
        both,
        maxTurns,
        note,
        sendLast,
      })
    )
      setNote("");
  }

  return (
    <section className="card text-sm" aria-live="polite">
      <header className="flex flex-wrap items-baseline gap-x-2 gap-y-1 border-b border-border px-3 py-2.5">
        <h2 className="font-medium">대화창 연결</h2>
        <span className="text-xs text-muted">
          한쪽 AI의 답이 끝나면 바로 다른 쪽의 다음 메시지가 됩니다.
        </span>
      </header>

      {links.length > 0 && (
        <ul className="divide-y divide-border/70">
          {links.map((l) => {
            const st = STATUS[l.status];
            const live =
              l.status === "on"
                ? (l.members ?? [l.from, l.to]).find(
                    (id) => byId(id)?.state === "working",
                  )
                : undefined;
            const shown = expanded === l.id ? l.log : l.log.slice(-2);
            return (
              <li key={l.id} className="space-y-2 px-3 py-2.5">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  {l.members ? (
                    <>
                      <span className="text-xs text-muted">대화방</span>
                      {l.members.map((m, i) => (
                        <span key={m} className="flex items-center gap-1">
                          {i > 0 && <span className="text-muted">→</span>}
                          <button
                            className="max-w-[9rem] truncate font-medium underline-offset-2 hover:underline"
                            onClick={() => onOpenTerminal?.(m)}
                          >
                            {name(m)}
                          </button>
                        </span>
                      ))}
                    </>
                  ) : (
                    <>
                      <button
                        className="max-w-[40%] truncate font-medium underline-offset-2 hover:underline"
                        onClick={() => onOpenTerminal?.(l.from)}
                      >
                        {name(l.from)}
                      </button>
                      <span
                        className="text-muted"
                        aria-label={l.both ? "서로" : "한 방향"}
                      >
                        {l.both ? "↔" : "→"}
                      </span>
                      <button
                        className="max-w-[40%] truncate font-medium underline-offset-2 hover:underline"
                        onClick={() => onOpenTerminal?.(l.to)}
                      >
                        {name(l.to)}
                      </button>
                    </>
                  )}
                  <span className={`badge ${st.cls}`}>{st.text}</span>
                  <span className="text-xs text-muted">
                    {l.turns}/{l.maxTurns}번
                  </span>
                </div>
                {l.note && <p className="text-xs text-muted">목적: {l.note}</p>}
                {live && (
                  <p className="flex items-center gap-1.5 text-xs text-accent">
                    <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-accent" />
                    {name(live)} 답하는 중
                  </p>
                )}
                {l.waiting && (
                  <p className="text-xs text-warn">
                    {name(l.waiting)}이(가) 받을 수 있을 때까지 기다리는 중
                    (작업 중이거나 권한을 묻는 중)
                  </p>
                )}
                {l.endReason && (
                  <p className="text-xs text-muted">{l.endReason}</p>
                )}
                {shown.length > 0 && (
                  <ol className="space-y-1.5">
                    {shown.map((m) => (
                      <li
                        key={m.id}
                        className="rounded-md bg-surface-2 px-2.5 py-1.5"
                      >
                        <div className="flex flex-wrap items-baseline gap-x-2 text-[11px] text-muted">
                          <span className="text-foreground">
                            {name(m.from)}
                          </span>
                          <span>{fmtTime(m.ts)}</span>
                          {m.state === "held" && (
                            <span className="text-warn">전달 기다림</span>
                          )}
                          {m.state === "dropped" && <span>전달 안 됨</span>}
                          {VIA[m.via] && <span>{VIA[m.via]}</span>}
                        </div>
                        <p
                          className={`mt-0.5 whitespace-pre-wrap break-words text-[13px] ${expanded === l.id ? "" : "line-clamp-3"}`}
                        >
                          {m.text}
                        </p>
                      </li>
                    ))}
                  </ol>
                )}
                <div className="flex flex-wrap gap-1.5">
                  {l.log.length > 0 && (
                    <button
                      className="btn min-h-9 text-xs"
                      onClick={() =>
                        setExpanded(expanded === l.id ? null : l.id)
                      }
                    >
                      {expanded === l.id ? "접기" : `오간 답 ${l.log.length}개`}
                    </button>
                  )}
                  {l.status === "on" && (
                    <button
                      className="btn min-h-9 text-xs"
                      disabled={busy}
                      onClick={() => void call(`/links/${l.id}/pause`)}
                    >
                      멈춤
                    </button>
                  )}
                  {l.status === "paused" && (
                    <button
                      className="btn min-h-9 text-xs"
                      disabled={busy}
                      onClick={() => void call(`/links/${l.id}/resume`)}
                    >
                      이어가기
                    </button>
                  )}
                  {l.status === "ended" &&
                    !l.members &&
                    canLinkBoth(l, byId) && (
                      <button
                        className="btn min-h-9 text-xs"
                        disabled={busy}
                        onClick={() => void call(`/links/${l.id}/resume`)}
                      >
                        {l.maxTurns}번 더
                      </button>
                    )}
                  <button
                    className="btn ml-auto min-h-9 text-xs"
                    disabled={busy}
                    onClick={() => void call(`/links/${l.id}/remove`)}
                  >
                    {l.status === "ended" ? "지우기" : "끊기"}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {able.length >= 2 && a && b ? (
        <div
          className={`space-y-2 px-3 py-2.5 ${links.length ? "border-t border-border" : ""}`}
        >
          {able.length >= 3 && (
            <div
              className="flex gap-1.5 text-xs"
              role="group"
              aria-label="잇는 방식"
            >
              <button
                className={`btn min-h-8 text-xs ${room ? "" : "btn-primary"}`}
                aria-pressed={!room}
                onClick={() => setRoom(false)}
              >
                둘 잇기
              </button>
              <button
                className={`btn min-h-8 text-xs ${room ? "btn-primary" : ""}`}
                aria-pressed={room}
                onClick={() => setRoom(true)}
              >
                대화방 (3개 이상)
              </button>
            </div>
          )}
          {room && able.length >= 3 ? (
            <div className="space-y-1">
              <p className="text-[11px] text-muted">
                누른 순서대로 말합니다. 각 AI는 자기 차례에 지난 차례 뒤로 다른
                AI들이 한 말을 모두 읽습니다.
              </p>
              <div className="flex flex-wrap gap-1.5">
                {able.map((s) => {
                  const at = picked.indexOf(s.id);
                  return (
                    <button
                      key={s.id}
                      className={`btn min-h-9 max-w-[12rem] truncate text-xs ${at >= 0 ? "border-accent text-accent" : ""}`}
                      aria-pressed={at >= 0}
                      disabled={at < 0 && picked.length >= 6}
                      onClick={() =>
                        setPicked(
                          at >= 0
                            ? picked.filter((x) => x !== s.id)
                            : [...picked, s.id],
                        )
                      }
                    >
                      {at >= 0 ? `${at + 1}. ` : ""}
                      {sessionTitle(s)}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
              <select
                className="input min-h-10 text-xs"
                aria-label="보내는 대화창"
                value={a.id}
                onChange={(e) => setFrom(e.target.value)}
              >
                {able.map((s) => (
                  <option key={s.id} value={s.id}>
                    {sessionTitle(s)}
                  </option>
                ))}
              </select>
              <button
                className="btn min-h-10 px-3"
                title={both ? "서로 주고받음" : "한 방향으로만"}
                aria-pressed={both}
                onClick={() => setBoth(!both)}
              >
                {both ? "↔" : "→"}
              </button>
              <select
                className="input min-h-10 text-xs"
                aria-label="받는 대화창"
                value={b.id}
                onChange={(e) => setTo(e.target.value)}
              >
                {able
                  .filter((s) => s.id !== a.id)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {sessionTitle(s)}
                    </option>
                  ))}
              </select>
            </div>
          )}
          <input
            className="input min-h-10 text-xs"
            placeholder="잇는 목적 (선택, 두 AI에게 보임) 예: API 모양을 같이 정하기"
            value={note}
            maxLength={300}
            onChange={(e) => setNote(e.target.value)}
          />
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-muted">
            <label className="flex items-center gap-1.5">
              최대
              <select
                className="input min-h-9 w-auto"
                value={maxTurns}
                onChange={(e) => setMaxTurns(Number(e.target.value))}
              >
                {TURNS.map((n) => (
                  <option key={n} value={n}>
                    {n}번
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                className="h-4 w-4 accent-accent"
                checked={sendLast}
                onChange={(e) => setSendLast(e.target.checked)}
              />
              마지막 답부터 바로 보내기
            </label>
            <button
              className="btn btn-primary ml-auto min-h-10 px-4"
              disabled={busy || (room && able.length >= 3 && picked.length < 3)}
              onClick={() => void join()}
            >
              {room && able.length >= 3 ? "방 만들기" : "잇기"}
            </button>
          </div>
          <p className="text-[11px] text-muted">
            {room && able.length >= 3
              ? "정한 횟수가 되거나 누군가 더 할 말이 없다고 하면 멈춥니다. 끝난 대화창은 차례에서 빠집니다."
              : both
                ? "두 AI가 답을 주고받다가 정한 횟수가 되거나 한쪽이 더 할 말이 없다고 하면 멈춥니다."
                : "앞쪽 AI의 답만 뒤쪽으로 갑니다."}{" "}
            받는 쪽이 권한을 묻는 중이면 끝날 때까지 넣지 않습니다.
          </p>
        </div>
      ) : (
        links.length > 0 && (
          <p className="border-t border-border px-3 py-2 text-xs text-muted">
            대화형 Claude·Codex 세션이 둘 이상 실행 중이면 새로 이을 수
            있습니다.
          </p>
        )
      )}
      {error && (
        <p className="border-t border-border px-3 py-2 text-xs text-danger">
          {error}
        </p>
      )}
    </section>
  );
}

function canLinkBoth(
  l: SessionLink,
  byId: (id: string) => SessionInfo | undefined,
): boolean {
  const a = byId(l.from);
  const b = byId(l.to);
  return !!a && !!b && canLink(a) && canLink(b);
}
