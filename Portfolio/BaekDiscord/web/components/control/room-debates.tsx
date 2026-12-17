"use client";

import { useEffect, useState } from "react";
import { runnerFetch, type RunnerSettings } from "@/lib/runner/settings";
import { when } from "./repo-picker";

interface Debate {
  id: string;
  topic: string;
  cwd: string;
  state: string;
  round: number;
  rounds: number;
  participants: Array<{ id: string; kind: string; label: string }>;
  turns: Array<{ who: string; round: number; text: string; error?: boolean }>;
  says?: Array<{ who: string; text: string; at: number; round: number }>;
  verdict: string | null;
  createdAt: number;
}

/** Debates about this project: read them, answer in your own seat, or put in a word. Starting one is the host's (it spends their AI). */
export function RoomDebates({ settings, me, root }: { settings: RunnerSettings; me: string; root: string }) {
  const [list, setList] = useState<Debate[] | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let stale = false;
    const load = () =>
      runnerFetch<{ debates: Debate[] }>(settings, "/debates")
        .then((r) => !stale && setList(r.debates.filter((d) => d.cwd.toLowerCase().startsWith(root.toLowerCase()))))
        .catch((e: Error) => !stale && setErr(e.message));
    void load();
    const t = setInterval(load, 8000);
    return () => {
      stale = true;
      clearInterval(t);
    };
  }, [settings, root, tick]);

  async function send(id: string, action: "post" | "say", body: object) {
    setBusy(true);
    setErr(null);
    try {
      await runnerFetch(settings, `/debates/${id}/${action}`, { method: "POST", body: JSON.stringify({ text, ...body }) });
      setText("");
      setTick((n) => n + 1);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3 text-sm">
      {list?.length === 0 && <p className="text-muted">이 프로젝트의 토론이 없습니다. 방 주인이 관제 화면의 작업에서 토론을 열고 참가자에 사람 이름을 넣으면 여기에 나옵니다.</p>}
      {list?.map((d) => {
        const live = d.state === "running" || d.state === "waiting-web";
        const seat = live ? d.participants.find((p) => p.kind === "person" && p.label.toLowerCase() === me.toLowerCase() && !d.turns.some((t) => t.who === p.id && t.round === d.round)) : undefined;
        const name = (id: string) => d.participants.find((p) => p.id === id)?.label ?? id;
        return (
          <details key={d.id} className="rounded border border-border p-3" open={live}>
            <summary className="cursor-pointer">
              {d.topic.split("\n")[0].slice(0, 120)}
              <span className="text-xs text-muted">
                {" "}
                · {live ? `${d.round}/${d.rounds}라운드` : "끝남"} · {when(d.createdAt)}
              </span>
            </summary>
            <div className="mt-2 space-y-2">
              {d.turns.map((t, i) => (
                <div key={i} className="rounded bg-surface-2 p-2">
                  <p className="text-xs text-muted">
                    {name(t.who)} · {t.round}라운드
                  </p>
                  <p className="whitespace-pre-wrap break-words">{t.text}</p>
                </div>
              ))}
              {d.says?.map((s, i) => (
                <p key={`s${i}`} className="whitespace-pre-wrap break-words text-xs">
                  <span className="font-medium">{s.who}</span> {s.text}
                </p>
              ))}
              {d.verdict && <p className="whitespace-pre-wrap break-words rounded border border-accent/60 p-2">{d.verdict}</p>}
              {live && (
                <>
                  {seat && <p className="text-xs text-accent">{d.round}라운드에 내 차례가 있습니다.</p>}
                  <textarea className="input min-h-20 w-full" aria-label="토론에 할 말" value={text} onChange={(e) => setText(e.target.value)} />
                  <div className="flex flex-wrap gap-2">
                    {seat && (
                      <button className="btn btn-primary min-h-11" disabled={busy || !text.trim()} onClick={() => void send(d.id, "post", { as: seat.id, round: d.round })}>
                        내 차례로 답하기
                      </button>
                    )}
                    <button className="btn min-h-11" disabled={busy || !text.trim()} onClick={() => void send(d.id, "say", {})}>
                      끼어들어 한마디
                    </button>
                  </div>
                </>
              )}
            </div>
          </details>
        );
      })}
      {err && <p className="text-xs text-danger">{err}</p>}
    </div>
  );
}
