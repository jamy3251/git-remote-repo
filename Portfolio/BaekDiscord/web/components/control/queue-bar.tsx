"use client";

import { useEffect, useState } from "react";
import type { QueuedJob } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { shortPath } from "./labels";

interface QueueState {
  jobs: QueuedJob[];
  running: number;
  max: number;
}

const jobTitle = (j: QueuedJob) => j.req.name || (j.req.goal || j.req.prompt || "").split(/\r?\n/)[0].slice(0, 60) || j.req.preset;

/** Work waiting for a free session slot. Hidden while nothing waits. */
export function QueueBar({ runner }: { runner: RunnerApi }) {
  const { settings, status, info, sessions } = runner;
  const [q, setQ] = useState<QueueState | null>(null);
  const open = status === "open" && info?.demo !== true;
  // A session starting or ending changes the queue: read it again then, and every 5 seconds meanwhile.
  const tick = sessions.length + sessions.filter((s) => s.status === "running").length * 100;

  useEffect(() => {
    if (!open) return;
    let stale = false;
    const load = () =>
      runnerFetch<QueueState>(settings, "/queue")
        .then((r) => !stale && setQ(r))
        .catch(() => undefined);
    void load();
    const t = setInterval(load, 5000);
    return () => {
      stale = true;
      clearInterval(t);
    };
  }, [open, settings, tick]);

  if (!open || !q || q.jobs.length === 0) return null;

  async function cancel(id: string) {
    try {
      const r = await runnerFetch<{ jobs: QueuedJob[] }>(settings, `/queue/${id}/cancel`, { method: "POST" });
      setQ((prev) => (prev ? { ...prev, jobs: r.jobs } : prev));
    } catch {
      /* the next poll shows the truth */
    }
  }

  return (
    <section className="card text-sm" aria-live="polite">
      <header className="flex items-baseline gap-2 border-b border-border px-3 py-2">
        <h2 className="font-medium">대기열</h2>
        <span className="text-xs text-muted">
          {q.jobs.length}개 대기 · 실행 중 {q.running}/{q.max}. 세션이 끝나면 순서대로 시작합니다.
        </span>
      </header>
      <ol className="divide-y divide-border/70">
        {q.jobs.map((j, i) => (
          <li key={j.id} className="flex items-center gap-2 px-3 py-2">
            <span className="w-5 shrink-0 text-xs text-muted">{i + 1}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate">{jobTitle(j)}</span>
              <span className="block truncate font-mono text-[11px] text-muted">
                {j.req.cwd ? shortPath(j.req.cwd, 40) : "기본 폴더"}
                {j.waiting ? ` · ${j.waiting}` : ""}
              </span>
            </span>
            <button className="btn min-h-9 shrink-0 text-xs" onClick={() => void cancel(j.id)}>
              빼기
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}
