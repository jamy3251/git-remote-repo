"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Catchup } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";

const KEY = "devhub.lastSeen";
/** Away shorter than this is not "away". */
const AWAY_MS = 20 * 60_000;

function readSeen(): number | null {
  try {
    const v = Number(localStorage.getItem(KEY));
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}
function writeSeen(t: number): void {
  try {
    localStorage.setItem(KEY, String(t));
  } catch {
    /* private window: the strip just shows less */
  }
}

const hm = (t: number) => new Date(t).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
const when = (t: number) => {
  const d = new Date(t);
  return d.toDateString() === new Date().toDateString() ? hm(t) : `${d.getMonth() + 1}/${d.getDate()} ${hm(t)}`;
};
const STATUS: Record<string, string> = { exited: "끝", killed: "중단", error: "오류", running: "진행" };

/**
 * "While you were away" (from CaCaoTalk): when you come back after a while, one strip says what ended,
 * what others left in handoff records, and what team memory waits for you. It stays until you say you saw it.
 */
export function CatchupBar({ runner }: { runner: RunnerApi }) {
  const { settings, status, info } = runner;
  const [c, setC] = useState<Catchup | null>(null);
  const [open, setOpen] = useState(false);
  const shown = useRef(false);
  const live = status === "open" && info?.demo !== true;

  const check = useCallback(() => {
    const seen = readSeen();
    const now = Date.now();
    if (seen === null) return writeSeen(now);
    if (now - seen < AWAY_MS) return;
    runnerFetch<{ catchup: Catchup }>(settings, `/catchup?since=${seen}`)
      .then((r) => {
        if (r.catchup.text) {
          shown.current = true;
          setC(r.catchup);
        } else writeSeen(now);
      })
      .catch(() => undefined);
  }, [settings]);

  useEffect(() => {
    if (!live) return;
    check();
    // Leaving the page counts as having seen it, unless a strip is still waiting to be read.
    const onVis = () => {
      if (document.visibilityState === "hidden") {
        if (!shown.current) writeSeen(Date.now());
      } else check();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [live, check]);

  if (!live || !c) return null;
  const seen = () => {
    writeSeen(Date.now());
    shown.current = false;
    setC(null);
    setOpen(false);
  };
  const toConfirm = c.memory.filter((m) => m.state === "proposed");

  return (
    <section className="rounded-lg border border-accent/40 bg-accent/5 px-3 py-2.5" aria-label="자리 비운 동안">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="text-xs font-medium text-accent">자리 비운 동안</span>
        <span className="text-[11px] text-muted">{when(c.since)}부터</span>
        <span className="text-[13px]">{c.text}</span>
        <span className="ml-auto flex gap-2">
          <button className="btn min-h-9 text-xs" onClick={() => setOpen((v) => !v)}>
            {open ? "접기" : "자세히"}
          </button>
          <button className="btn btn-primary min-h-9 text-xs" onClick={seen}>
            확인
          </button>
        </span>
      </div>
      {open && (
        <div className="mt-2 space-y-2 text-[13px]">
          {c.finished.length > 0 && (
            <ul className="space-y-0.5">
              {c.finished.map((f) => (
                <li key={f.id} className="flex items-baseline gap-2">
                  <span className={`w-8 shrink-0 text-[11px] ${f.status === "exited" ? "text-ok" : "text-danger"}`}>{STATUS[f.status] ?? f.status}</span>
                  <span className="min-w-0 flex-1 truncate">
                    {f.name}
                    {f.summary && <span className="text-muted"> · {f.summary}</span>}
                  </span>
                  <span className="shrink-0 text-[11px] text-muted">
                    {f.author ? `${f.author} · ` : ""}
                    {when(f.endedAt)}
                    {f.costUsd !== null ? ` · $${f.costUsd.toFixed(2)}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {c.handoffs.length > 0 && (
            <ul className="space-y-1">
              {c.handoffs.map((h, i) => (
                <li key={`${h.at}-${i}`}>
                  <span className="text-[11px] text-muted">
                    {h.author} · {h.project} · {when(h.at)}
                  </span>
                  <div>{h.title}</div>
                  {h.next.length > 0 && <div className="text-xs text-muted">남긴 일: {h.next.join(" / ")}</div>}
                </li>
              ))}
            </ul>
          )}
          {c.memory.length > 0 && (
            <ul className="space-y-0.5">
              {c.memory.map((m) => (
                <li key={`${m.root}-${m.id}`} className="flex items-baseline gap-2">
                  <span className={`w-12 shrink-0 text-[11px] ${m.state === "proposed" ? "text-warn" : "text-ok"}`}>{m.state === "proposed" ? "확인할 것" : "확정"}</span>
                  <span className="min-w-0 flex-1">{m.text}</span>
                  <span className="shrink-0 text-[11px] text-muted">
                    {m.by} · {m.project}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {toConfirm.length > 0 && <p className="text-[11px] text-muted">팀 기억은 PM 카드의 &ldquo;팀 기억&rdquo;에서 확정하거나 거절합니다.</p>}
        </div>
      )}
    </section>
  );
}
