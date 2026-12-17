"use client";

import { useEffect, useState } from "react";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";

/** Shapes of GET /agents/map (runner/src/agentmap.ts AgentSnapshot). Kept here until they move to the protocol. */
interface MapAction {
  at: number;
  kind: "read" | "edit" | "write" | "run" | "search" | "web" | "other";
  tool: string;
  path?: string;
  command?: string;
}
interface MapCard {
  id: string;
  name: string;
  kind: string;
  role: string | null;
  by: string | null;
  source: string;
  status: "working" | "idle" | "ended";
  now: string | null;
  claims: Array<{ paths: string[]; why: string; since: number; expiresAt: number }>;
  actions: MapAction[];
  unread: number;
  lastAt: number;
}
interface MapSnapshot {
  at: number;
  agents: MapCard[];
  conflicts: Array<{ at: number; kind: "claim" | "edit"; paths: string[]; who: Array<{ agent: string; name: string; why: string | null }> }>;
  relations: Array<{ at: number; from: string; to: string; kind: "tell" | "handoff" | "review" | "conflict" | "claim"; text: string }>;
}

const POLL_MS = 5000;
const STATUS: Record<MapCard["status"], string> = { working: "일하는 중", idle: "쉬는 중", ended: "끝남" };
const VERB: Record<MapAction["kind"], string> = { read: "읽음", edit: "고침", write: "씀", run: "실행", search: "찾음", web: "웹", other: "기타" };
const REL: Record<MapSnapshot["relations"][number]["kind"], string> = { tell: "말", handoff: "인계", review: "검토", conflict: "겹침", claim: "맡음" };
const clock = (t: number) => {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
};

/**
 * 에이전트 지도: which agents work in this project, what each is in charge of, what it is doing now,
 * which files it holds, and what they said to each other. Polled while the page is visible.
 */
export function AgentsNow({ runner, cwd }: { runner: RunnerApi; cwd: string }) {
  const { settings } = runner;
  const [snap, setSnap] = useState<MapSnapshot | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!cwd) return;
    let stale = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = () => {
      if (stale) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        timer = setTimeout(tick, POLL_MS);
        return;
      }
      void runnerFetch<{ map: MapSnapshot }>(settings, `/agents/map?cwd=${encodeURIComponent(cwd)}`)
        .then((r) => !stale && (setSnap(r.map), setErr(null)))
        .catch((e: Error) => !stale && setErr(e.message))
        .finally(() => {
          if (!stale) timer = setTimeout(tick, POLL_MS);
        });
    };
    tick();
    return () => {
      stale = true;
      if (timer) clearTimeout(timer);
    };
  }, [settings, cwd]);

  if (!cwd) return null;
  const nameOf = (id: string) => (id === "*" ? "모두" : (snap?.agents.find((a) => a.id === id)?.name ?? id));

  return (
    <section className="card">
      <header className="flex flex-wrap items-baseline gap-2 border-b border-border px-3 py-2.5">
        <h3 className="text-sm font-medium">에이전트 지도</h3>
        <span className="text-xs text-muted">{snap ? `지금 ${snap.agents.filter((a) => a.status !== "ended").length}개 · 담당, 지금 하는 일, 맡은 파일, 서로 오간 말 · 5초마다 갱신` : "불러오는 중…"}</span>
      </header>
      {err && <p className="px-3 pt-2 text-xs text-danger">{err}</p>}

      {snap && snap.conflicts.length > 0 && (
        <ul className="space-y-1 border-b border-border px-3 py-2">
          {snap.conflicts.map((c, i) => (
            <li key={i} className="text-[13px] leading-5">
              <span className="mr-1.5 rounded border border-warn/60 px-1 text-[10px] text-warn">{c.kind === "claim" ? "같은 곳 맡음" : "같은 파일 고침"}</span>
              {c.who.map((w) => `${w.name}${w.why ? `(${w.why})` : ""}`).join(" · ")}
              <span className="text-muted"> · {c.paths.join(", ")} · {clock(c.at)}</span>
            </li>
          ))}
        </ul>
      )}

      {snap && !snap.agents.length && <p className="px-3 py-3 text-xs text-muted">이 프로젝트에서 일하는 에이전트가 없습니다. 세션·작업반·맡겨 두기를 시작하면 여기에 나옵니다.</p>}
      <ul className="divide-y divide-border/70">
        {snap?.agents.map((a) => (
          <li key={a.id} className={`space-y-1 px-3 py-2 text-[13px] ${a.status === "ended" ? "opacity-60" : ""}`}>
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="font-medium">{a.name}</span>
              <span className="text-[11px] text-muted">
                {a.kind} · {STATUS[a.status]}
                {a.by ? ` · ${a.by}` : ""}
              </span>
              {a.unread > 0 && <span className="rounded border border-border px-1 text-[10px] text-muted">안 읽은 말 {a.unread}</span>}
              <span className="ml-auto text-[11px] text-muted">{clock(a.lastAt)}</span>
            </div>
            <p className="text-xs">
              <span className="text-muted">담당 </span>
              {a.role ?? <span className="text-muted">아직 밝히지 않음</span>}
            </p>
            {a.now && (
              <p className="text-xs">
                <span className="text-muted">지금 </span>
                <span className="font-mono">{a.now}</span>
              </p>
            )}
            {a.claims.map((c, i) => (
              <p key={i} className="text-xs">
                <span className="text-muted">맡은 곳 </span>
                <span className="font-mono">{c.paths.join(", ")}</span>
                <span className="text-muted">
                  {c.why ? ` · ${c.why}` : ""} · {clock(c.expiresAt)}까지
                </span>
              </p>
            ))}
            {a.actions.length > 0 && (
              <ol className="space-y-0.5 pt-0.5">
                {a.actions.map((x, i) => (
                  <li key={i} className="flex gap-2 text-[11px] text-muted">
                    <span className="w-10 shrink-0 tabular-nums">{clock(x.at)}</span>
                    <span className="w-8 shrink-0">{VERB[x.kind]}</span>
                    <span className="truncate font-mono">{x.path ?? x.command ?? x.tool}</span>
                  </li>
                ))}
              </ol>
            )}
          </li>
        ))}
      </ul>

      {snap && snap.relations.length > 0 && (
        <div className="border-t border-border px-3 py-2">
          <p className="pb-1 text-xs text-muted">서로 오간 것</p>
          <ol className="space-y-0.5">
            {snap.relations
              .slice(-12)
              .reverse()
              .map((r, i) => (
                <li key={i} className="flex gap-2 text-xs">
                  <span className="w-10 shrink-0 tabular-nums text-muted">{clock(r.at)}</span>
                  <span className="w-8 shrink-0 text-muted">{REL[r.kind]}</span>
                  <span className="min-w-0">
                    {nameOf(r.from)} → {nameOf(r.to)}: <span className="text-muted">{r.text}</span>
                  </span>
                </li>
              ))}
          </ol>
        </div>
      )}
    </section>
  );
}
