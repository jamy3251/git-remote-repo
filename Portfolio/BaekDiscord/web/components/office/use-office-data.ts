"use client";

import { useEffect, useState } from "react";
import type { ChangeReport, CrewBoard } from "@/lib/runner/protocol";
import { runnerFetch } from "@/lib/runner/settings";
import type { RunnerApi } from "@/lib/runner/use-runner";
import type { CrewMemberLite, DebateLite, OfficeInput } from "./behavior";
import { simulate } from "./sim";

export const POLL_MS = 4000;

interface Polled {
  boards: CrewBoard[];
  members: CrewMemberLite[];
  debates: DebateLite[];
  /** null: the route is missing (older runner) or failed. */
  reports: ChangeReport[] | null;
}

const EMPTY: Polled = { boards: [], members: [], debates: [], reports: null };

/**
 * Everything the office shows. Sessions, links, chat and events stream over the runner's
 * WebSocket (useRunner); crew boards, debates and change reports are polled over HTTP.
 * A route that fails (404 on a runner without it) just leaves that part empty.
 * In demo mode or without a connection the scripted simulation (sim.ts) is used instead.
 */
export function useOfficeData(runner: RunnerApi): { input: OfficeInput; demo: boolean; reason: string | null } {
  const { settings, status, info } = runner;
  // Without a token, refused, or closed on purpose: nothing real will come, so the script plays.
  // While (re)connecting the real (possibly empty) office stays, so it does not flip back and forth.
  const demo = info?.demo === true || !settings.token || status === "unauthorized" || status === "closed";
  const live = status === "open" && !demo;
  const [polled, setPolled] = useState<Polled>(EMPTY);
  const [now, setNow] = useState(() => Date.now());
  const [simStart] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!live) return;
    let stop = false;
    const get = async <T,>(path: string): Promise<T | null> => {
      try {
        return await runnerFetch<T>(settings, path);
      } catch {
        return null;
      }
    };
    const load = async () => {
      const [crew, debates, reports] = await Promise.all([
        get<{ boards: CrewBoard[]; members: CrewMemberLite[] }>("/crew"),
        get<{ debates: DebateLite[] }>("/debates"),
        get<{ reports: ChangeReport[] }>("/reports"),
      ]);
      if (stop) return;
      setPolled({
        boards: crew?.boards ?? [],
        members: crew?.members ?? [],
        debates: debates?.debates ?? [],
        reports: Array.isArray(reports?.reports) ? reports.reports : null,
      });
    };
    void load();
    const id = setInterval(load, POLL_MS);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [live, settings]);

  if (demo) {
    const reason = info?.demo ? "데모 러너입니다. 실제로 일하는 AI는 없고 연습 장면을 보여 줍니다." : "러너에 연결되지 않아 연습 장면을 보여 줍니다. 관제 화면에서 러너를 연결하면 실제 AI가 나타납니다.";
    return { input: simulate(now, simStart), demo, reason };
  }
  const waiting = status !== "open" ? "러너에 연결하는 중입니다." : null;
  return {
    input: {
      now,
      sessions: runner.sessions,
      worklog: runner.worklog,
      links: runner.links,
      boards: polled.boards,
      members: polled.members,
      debates: polled.debates,
      reports: polled.reports,
      chat: runner.chat,
      chatBusy: runner.chatBusy,
      events: runner.events,
    },
    demo,
    reason: waiting,
  };
}
