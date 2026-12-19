"use client";

import { createContext, useContext, useEffect, useMemo, useState } from "react";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { shortPath } from "./labels";

/** Set in a project's room: the screens inside are about that one project, so no folder is asked for or shown. */
export const FixedRepo = createContext<{ root: string; guest: boolean } | null>(null);
/** True on an invited friend's screen, where what only the host may do is left out. */
export const useGuest = (): boolean => useContext(FixedRepo)?.guest ?? false;

/** Git repositories the runner knows (recent sessions, work log, places reports were made), plus a typed folder. */
export function useRepos(runner: RunnerApi): { roots: string[]; folders: string[] } {
  const { settings, status, sessions, worklog, info } = runner;
  const cwdRoot = info?.cwdRoot ?? "";
  const fixed = useContext(FixedRepo)?.root;
  const [roots, setRoots] = useState<string[]>([]);
  const [projects, setProjects] = useState<string[]>([]);
  /** Folders in the work log that are no longer there; null until the runner has said. */
  const [gone, setGone] = useState<string[] | null>(null);
  useEffect(() => {
    if (status !== "open" || fixed) return;
    let stale = false;
    runnerFetch<{ roots: string[]; projects?: string[]; gone?: string[] }>(settings, "/repos")
      .then((r) => {
        if (stale) return;
        setRoots(r.roots);
        setProjects(r.projects ?? []);
        setGone(r.gone ?? []);
      })
      .catch(() => !stale && setGone((g) => g ?? []));
    return () => {
      stale = true;
    };
  }, [settings, status, worklog.length, fixed]);
  const folders = useMemo(() => {
    if (fixed) return [fixed];
    if (!gone) return []; // otherwise the panels open on an old folder for a moment and ask about it
    const all = [...new Set([...projects, ...roots, ...sessions.map((s) => s.cwd), ...worklog.map((e) => e.worktree?.original ?? e.cwd)])].filter((f) => !gone.includes(f)).slice(0, 20);
    // The folder that holds every project is rarely the one meant: the panels default to the first entry, so it goes last.
    const top = (f: string) => !!cwdRoot && f.replace(/[\\/]+$/, "").toLowerCase() === cwdRoot.replace(/[\\/]+$/, "").toLowerCase();
    return [...all.filter((f) => !top(f)), ...all.filter(top)];
  }, [fixed, gone, projects, roots, sessions, worklog, cwdRoot]);
  return { roots, folders };
}

export function RepoPicker({ id, value, onChange, folders }: { id: string; value: string; onChange: (v: string) => void; folders: string[] }) {
  if (useContext(FixedRepo)) return null;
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
