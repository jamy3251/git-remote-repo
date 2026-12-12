"use client";

import { useEffect, useMemo, useState } from "react";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { shortPath } from "./labels";

/** Git repositories the runner knows (recent sessions, work log, places reports were made), plus a typed folder. */
export function useRepos(runner: RunnerApi): { roots: string[]; folders: string[] } {
  const { settings, status, sessions, worklog } = runner;
  const [roots, setRoots] = useState<string[]>([]);
  useEffect(() => {
    if (status !== "open") return;
    let stale = false;
    runnerFetch<{ roots: string[] }>(settings, "/repos")
      .then((r) => !stale && setRoots(r.roots))
      .catch(() => undefined);
    return () => {
      stale = true;
    };
  }, [settings, status, worklog.length]);
  const folders = useMemo(() => [...new Set([...roots, ...sessions.map((s) => s.cwd), ...worklog.map((e) => e.worktree?.original ?? e.cwd)])].slice(0, 20), [roots, sessions, worklog]);
  return { roots, folders };
}

export function RepoPicker({ id, value, onChange, folders }: { id: string; value: string; onChange: (v: string) => void; folders: string[] }) {
  return (
    <>
      <input className="input min-h-10 min-w-0 flex-1 font-mono text-xs" list={id} value={value} onChange={(e) => onChange(e.target.value)} placeholder="저장소 폴더" />
      <datalist id={id}>
        {folders.map((f) => (
          <option key={f} value={f}>
            {shortPath(f, 50)}
          </option>
        ))}
      </datalist>
    </>
  );
}

export function when(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
