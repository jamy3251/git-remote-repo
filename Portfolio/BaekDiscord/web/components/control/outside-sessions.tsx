"use client";

import { useEffect, useState } from "react";
import type { OutsideSession } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";

const AGENT = { claude: "Claude Code", codex: "Codex" } as const;

/** Conversations a person opened in their own terminal. Read again when the runner says one changed. */
export function useOutside(runner: RunnerApi): OutsideSession[] {
  const { settings, status, info, rev } = runner;
  const [list, setList] = useState<OutsideSession[]>([]);
  useEffect(() => {
    if (status !== "open" || info?.demo) return;
    let stale = false;
    const read = () =>
      runnerFetch<{ sessions: OutsideSession[] }>(settings, "/outside")
        .then((r) => !stale && setList(r.sessions))
        .catch(() => undefined);
    void read();
    const t = setInterval(read, 60_000); // the last words move on while it works
    return () => {
      stale = true;
      clearInterval(t);
    };
  }, [settings, status, info?.demo, rev.outside]);
  return list;
}

function ago(since: number, now: number): string {
  const m = Math.max(0, Math.round((now - since) / 60_000));
  return m < 1 ? "방금" : m < 60 ? `${m}분째` : `${Math.floor(m / 60)}시간 ${m % 60}분째`;
}

/** Say the next thing here: the conversation goes on in DevHub with all it knew, in a copy of its own. */
function TakeOn({ runner, s }: { runner: RunnerApi; s: OutsideSession }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  const go = async () => {
    const note = text.trim();
    if (!note || busy) return;
    setBusy(true);
    setSaid(null);
    try {
      const r = await runnerFetch<{ session?: { name: string }; queued?: unknown }>(runner.settings, "/takeover", { method: "POST", body: JSON.stringify({ agent: s.agent, id: s.id, note }) });
      setText("");
      setSaid({ ok: true, text: r.queued ? "자리가 없어 대기열에 넣었습니다. 자리가 나면 시작합니다." : "위 세션 목록에서 이어서 하고 있습니다. 터미널 창은 닫아도 됩니다." });
    } catch (e) {
      setSaid({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <form
        className="mt-2 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void go();
        }}
      >
        <input className="input min-h-10 min-w-0 flex-1" aria-label={`${s.name}에 이어서 시킬 말`} placeholder="이어서 시킬 말" maxLength={400} value={text} onChange={(e) => setText(e.target.value)} />
        <button className="btn min-h-10 shrink-0 text-xs" disabled={busy || !text.trim()}>
          {busy ? "여는 중…" : "이어받기"}
        </button>
      </form>
      {said && <p className={`mt-1 text-xs ${said.ok ? "text-ok" : "text-danger"}`}>{said.text}</p>}
    </>
  );
}

export function OutsideSessions({ runner, list, onAll }: { runner: RunnerApi; list: OutsideSession[]; onAll: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  if (!list.length) return null;
  return (
    <section className="card p-3 text-sm">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="font-medium">터미널에서 직접 켠 대화 {list.length}</h2>
          <p className="text-xs text-muted">멈춘 대화는 여기서 바로 이어서 시킬 수 있습니다.</p>
        </div>
        <button className="btn min-h-9 shrink-0 text-xs" onClick={onAll}>
          지난 대화
        </button>
      </div>
      <ul className="mt-2 divide-y divide-border">
        {list.map((s) => (
          <li key={s.id} className="py-2">
            <div className="flex items-center gap-2">
              <span className={`shrink-0 text-xs ${s.state === "waiting" ? "text-warn" : "text-ok"}`}>{s.state === "waiting" ? "답 기다림" : "일하는 중"}</span>
              <span className="min-w-0 truncate font-medium">{s.name}</span>
              <span className="ml-auto shrink-0 text-[11px] text-muted">{ago(s.since, now)}</span>
            </div>
            <div className="truncate text-[11px] text-muted" title={s.cwd}>
              {AGENT[s.agent]} · {s.cwd}
            </div>
            {s.asked && <p className="mt-1 truncate text-xs text-muted">시킨 일: {s.asked}</p>}
            {s.said && <p className="mt-0.5 line-clamp-2 break-words text-xs">{s.said}</p>}
            {s.state === "waiting" && <TakeOn runner={runner} s={s} />}
          </li>
        ))}
      </ul>
    </section>
  );
}
