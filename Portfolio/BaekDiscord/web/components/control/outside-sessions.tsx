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

export function OutsideSessions({ list, onTakeover }: { list: OutsideSession[]; onTakeover: () => void }) {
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
          <p className="text-xs text-muted">보기만 합니다. 여기서 시키려면 이어받으세요.</p>
        </div>
        <button className="btn min-h-9 shrink-0 text-xs" onClick={onTakeover}>
          이어받기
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
          </li>
        ))}
      </ul>
    </section>
  );
}
