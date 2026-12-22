"use client";

import { useEffect, useState } from "react";
import type { TellAll, TellReach, TellTo } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";

const PREFIX = /^\s*@(모두|전체|all)(?=\s|$)/i;
/** "@모두 할 말" in the control composer goes to every AI instead of the control AI. */
export const isTell = (text: string) => PREFIX.test(text);
export const tellText = (text: string) => text.replace(PREFIX, "").trim();

/** Messages to everyone and their replies; `watching` also keeps the count of who would hear it fresh. */
export function useTells(runner: RunnerApi, watching: boolean) {
  const { settings, status, info, rev, sessions } = runner;
  const [list, setList] = useState<TellAll[]>([]);
  const [reach, setReach] = useState<TellReach | null>(null);
  const [interrupt, setInterrupt] = useState(false);
  const [take, setTake] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = sessions.filter((s) => s.status === "running").length;
  useEffect(() => {
    if (status !== "open" || info?.demo) return;
    let stale = false;
    runnerFetch<{ tells: TellAll[]; reach: TellReach }>(settings, "/tell-all")
      .then((r) => {
        if (stale) return;
        setList(r.tells);
        setReach(r.reach);
      })
      .catch(() => undefined);
    return () => {
      stale = true;
    };
  }, [settings, status, info?.demo, rev.tells, rev.outside, watching, running]);
  const send = async (text: string, confirm: boolean): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      const r = await runnerFetch<{ tell: TellAll }>(settings, "/tell-all", { method: "POST", body: JSON.stringify({ text, interrupt, take, confirm }) });
      setList((l) => [...l.filter((t) => t.id !== r.tell.id), r.tell]);
      setInterrupt(false);
      setTake(false);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { list, reach, interrupt, setInterrupt, take, setTake, busy, error, send };
}

/** Above the composer while "@모두" is typed: who will hear it, before it is sent. */
export function TellStrip({ tells: t }: { tells: ReturnType<typeof useTells> }) {
  const r = t.reach;
  const out = r ? [r.oneShot ? `한 번 실행 ${r.oneShot}개` : "", r.terminalWorking ? `터미널에서 일하는 대화 ${r.terminalWorking}개` : "", r.terminalWaiting && !t.take ? `터미널에서 멈춘 대화 ${r.terminalWaiting}개` : ""].filter(Boolean) : [];
  return (
    <div className="mb-2 space-y-1.5 rounded-md border border-accent/40 bg-accent/5 px-3 py-2 text-xs">
      {r ? (
        <p>
          <span className="font-medium">{r.now + (t.take ? r.terminalWaiting : 0) ? `AI ${r.now + (t.take ? r.terminalWaiting : 0)}개가 바로 듣습니다` : "지금 바로 듣는 AI는 없습니다"}</span>
          {r.asking > 0 && <span className="text-muted"> · {r.asking}개는 허락을 묻는 중이라 답한 뒤에</span>}
          {out.length > 0 && <span className="text-muted"> · 못 듣는 것: {out.join(", ")}</span>}
        </p>
      ) : (
        <p className="text-muted">들을 AI를 세는 중…</p>
      )}
      <div className="flex flex-wrap gap-x-4 gap-y-1.5">
        <label className="flex min-h-8 items-center gap-1.5">
          <input type="checkbox" className="h-4 w-4 accent-accent" checked={t.interrupt} onChange={(e) => t.setInterrupt(e.target.checked)} />
          하던 일을 멈추고 듣게
        </label>
        {r !== null && r.terminalWaiting > 0 && (
          <label className="flex min-h-8 items-center gap-1.5">
            <input type="checkbox" className="h-4 w-4 accent-accent" checked={t.take} onChange={(e) => t.setTake(e.target.checked)} />
            터미널에서 멈춘 대화 {r.terminalWaiting}개도 이어받아 전하기
          </label>
        )}
      </div>
      {t.error && <p className="text-danger">{t.error}</p>}
    </div>
  );
}

const STATE: Record<TellTo["state"], { text: string; cls: string }> = {
  held: { text: "기다림", cls: "text-warn" },
  sent: { text: "듣고 일하는 중", cls: "text-accent" },
  answered: { text: "답함", cls: "text-ok" },
  ended: { text: "답 없이 끝남", cls: "text-muted" },
  missed: { text: "못 닿음", cls: "text-muted" },
};

/** The message as said, and everyone's reply in one place. */
export function TellCard({ tell, live, onOpen }: { tell: TellAll; live: Set<string>; onOpen: (session: string) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const reached = tell.to.filter((r) => r.state !== "missed");
  const missed = tell.to.filter((r) => r.state === "missed");
  return (
    <div className="flex justify-end">
      <div className="w-full max-w-[92%] overflow-hidden rounded-2xl rounded-br-md border border-accent/40 bg-surface-2">
        <div className="bg-accent-strong px-3.5 py-2 text-white">
          <div className="text-[11px] text-white/75">
            {tell.ai ? `${tell.by} → ${tell.to.map((r) => r.name).join(", ")}` : "모두에게"}{tell.interrupt ? " · 하던 일 멈추고" : ""} · {new Date(tell.at).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })}
          </div>
          <p className="whitespace-pre-wrap break-words text-[15px] leading-relaxed">{tell.text}</p>
        </div>
        <p className="px-3.5 pt-2 text-xs text-muted">
          {reached.length ? `${reached.length}개 중 ${tell.to.filter((r) => r.state === "answered").length}개가 답함` : "들은 AI가 없습니다"}
        </p>
        <ul className="divide-y divide-border px-3.5 pb-1">
          {reached.map((r, i) => {
            const key = r.session ?? String(i);
            return (
              <li key={key} className="py-2 text-[13px]">
                <div className="flex items-center gap-2">
                  <span className="min-w-0 truncate font-medium">{r.name}</span>
                  <span className={`shrink-0 text-[11px] ${STATE[r.state].cls}`}>{STATE[r.state].text}</span>
                  {r.session && live.has(r.session) && (
                    <button className="ml-auto min-h-8 shrink-0 text-[11px] text-muted hover:text-foreground" onClick={() => onOpen(r.session!)}>
                      화면 보기
                    </button>
                  )}
                </div>
                {r.why && <p className="text-xs text-muted">{r.why}</p>}
                {r.answer && (
                  <button className={`mt-0.5 block w-full whitespace-pre-wrap break-words text-left leading-snug ${open === key ? "" : "line-clamp-3"}`} aria-expanded={open === key} onClick={() => setOpen(open === key ? null : key)}>
                    {r.answer}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
        {missed.length > 0 && (
          <details className="border-t border-border px-3.5 py-2 text-xs text-muted">
            <summary className="cursor-pointer">못 닿은 AI {missed.length}개</summary>
            <ul className="mt-1 space-y-1">
              {missed.map((r, i) => (
                <li key={i}>
                  <span className="text-foreground">{r.name}</span> — {r.why}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </div>
  );
}
