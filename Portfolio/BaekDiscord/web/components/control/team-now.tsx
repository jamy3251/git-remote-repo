"use client";

import { useCallback, useEffect, useState } from "react";
import type { TeamPulse } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { when } from "./repo-picker";

const ago = (t: number) => {
  const h = Math.round((Date.now() - t) / 3_600_000);
  return h < 1 ? "방금" : h < 24 ? `${h}시간 전` : `${Math.round(h / 24)}일 전`;
};

/**
 * 팀은 지금: who is doing what, read from git and .devhub (the same on every member's PC).
 * Remote branches are as fresh as the last fetch, so the fetch time is shown and fetching is a button.
 */
export function TeamNow({ runner, cwd }: { runner: RunnerApi; cwd: string }) {
  const { settings } = runner;
  const [pulse, setPulse] = useState<TeamPulse | null>(null);
  const [busy, setBusy] = useState<"load" | "fetch" | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(
    async (fresh: boolean) => {
      setBusy("load");
      try {
        const r = await runnerFetch<{ pulse: TeamPulse }>(settings, `/team/pulse?cwd=${encodeURIComponent(cwd)}${fresh ? "&fresh=1" : ""}`);
        setPulse(r.pulse);
        setErr(null);
      } catch (e) {
        setErr((e as Error).message);
      } finally {
        setBusy(null);
      }
    },
    [settings, cwd],
  );

  // First look at a folder: the cached picture (a minute old at most).
  useEffect(() => {
    if (!cwd) return;
    let stale = false;
    void runnerFetch<{ pulse: TeamPulse }>(settings, `/team/pulse?cwd=${encodeURIComponent(cwd)}`)
      .then((r) => !stale && (setPulse(r.pulse), setErr(null)))
      .catch((e: Error) => !stale && setErr(e.message));
    return () => {
      stale = true;
    };
  }, [settings, cwd]);

  async function fetchRemote() {
    setBusy("fetch");
    try {
      const r = await runnerFetch<{ pulse: TeamPulse }>(settings, "/team/pulse/fetch", { method: "POST", body: JSON.stringify({ root: cwd }) });
      setPulse(r.pulse);
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  if (!cwd) return null;
  const people = pulse?.members.filter((m) => m.id || m.commits || m.branches.length) ?? [];

  return (
    <section className="card">
      <header className="flex flex-wrap items-baseline gap-2 border-b border-border px-3 py-2.5">
        <h3 className="text-sm font-medium">팀은 지금</h3>
        <span className="text-xs text-muted">
          {pulse ? `최근 ${pulse.days}일 커밋과 아직 합치지 않은 브랜치${pulse.base ? ` (기준 ${pulse.base})` : ""} · 원격 받은 때 ${pulse.fetchedAt ? when(pulse.fetchedAt) : "모름"}` : "불러오는 중…"}
        </span>
        <span className="ml-auto flex gap-1.5">
          <button className="btn min-h-8 text-xs" disabled={!!busy} onClick={() => void load(true)}>
            {busy === "load" ? "읽는 중…" : "새로 고침"}
          </button>
          <button className="btn min-h-8 text-xs" disabled={!!busy} onClick={() => void fetchRemote()} title="git fetch: 원격의 브랜치만 받아 옵니다. 내 작업은 건드리지 않습니다">
            {busy === "fetch" ? "받는 중…" : "원격 새로 받기"}
          </button>
        </span>
      </header>
      {err && <p className="px-3 pt-2 text-xs text-danger">{err}</p>}

      {pulse && pulse.overlaps.length > 0 && (
        <ul className="space-y-1 border-b border-border px-3 py-2">
          {pulse.overlaps.map((o, i) => (
            <li key={i} className="text-[13px] leading-5">
              <span className="mr-1.5 rounded border border-warn/60 px-1 text-[10px] text-warn">{o.level === "file" ? "같은 파일" : "같은 폴더"}</span>
              {o.who.map((w) => `${w.name}(${w.branch})`).join("와 ")}
              <span className="text-muted"> · {o.level === "file" ? o.files.join(", ") : o.areas.join(", ")} · 합치기 전에 이야기해 두세요</span>
              {o.conflicts?.length ? <span className="text-danger"> · 지금 합치면 충돌: {o.conflicts.join(", ")}</span> : o.conflicts ? <span className="text-ok"> · 지금 합쳐도 충돌은 없음</span> : null}
            </li>
          ))}
        </ul>
      )}

      {pulse && !people.length && <p className="px-3 py-3 text-xs text-muted">최근 {pulse.days}일 커밋도, 진행 중인 브랜치도 없습니다.</p>}
      <ul className="divide-y divide-border/70">
        {people.map((m) => (
          <li key={m.id ?? m.name} className="space-y-1 px-3 py-2 text-[13px]">
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="font-medium">{m.name}</span>
              {!m.id && <span className="text-[11px] text-muted">명단에 없음</span>}
              <span className="text-xs text-muted">
                {m.commits ? `커밋 ${m.commits}개${m.areas.length ? ` · ${m.areas.join(", ")}` : ""}` : `최근 ${pulse!.days}일 기록 없음`}
              </span>
              {m.lastAt && <span className="ml-auto text-[11px] text-muted">{ago(m.lastAt)}</span>}
            </div>
            {m.lastSubject && <p className="truncate text-xs text-muted">최근: {m.lastSubject}</p>}
            {m.branches.map((b) => (
              <p key={b.name} className="text-xs">
                <span className="font-mono">{b.name}</span>
                <span className="text-muted">
                  {" "}
                  · 커밋 {b.ahead}개 · {b.areas.join(", ")}
                  {b.remote ? " · 원격" : ""} · {ago(b.lastAt)}
                </span>
              </p>
            ))}
            {(m.waiting.length > 0 || m.handed.length > 0) && (
              <p className="text-xs text-muted">
                {[m.waiting.length ? `동의 기다리는 보고서 ${m.waiting.length}개: ${m.waiting.slice(0, 2).join(", ")}` : "", m.handed.length ? `넘겨받을 일 ${m.handed.length}개: ${m.handed.slice(0, 2).join(", ")}` : ""].filter(Boolean).join(" · ")}
              </p>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
