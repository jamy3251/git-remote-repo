"use client";

import { useEffect, useState } from "react";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { when } from "./repo-picker";

const KIND: Record<string, string> = { decision: "정할 것", resource: "자료", account: "계정·권한", key: "키·토큰", install: "설치", device: "실기기·실물 확인", review: "확인·검토", other: "기타" };

interface Ask {
  id: string;
  root: string | null;
  kind: string;
  title: string;
  why: string;
  how: string;
  blocking: boolean;
  from: string;
  fromKind: "ai" | "system";
  session?: string | null;
  delivered?: boolean;
  options?: string[];
  at: number;
  state: "open" | "done" | "declined";
  answer: string | null;
  answeredBy: string | null;
  answeredAt: number | null;
}

/**
 * 부탁함 (runner/src/asks.ts): what an AI or DevHub needs from a person, with why and how. The answer goes
 * back to the AI that asked. A secret is set where it belongs (.env, the CLI), never typed in here.
 */
export function AsksPanel({ runner, onChange }: { runner: RunnerApi; onChange?: () => void }) {
  const [asks, setAsks] = useState<Ask[] | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [past, setPast] = useState(false);

  useEffect(() => {
    let stale = false;
    runnerFetch<{ asks: Ask[] }>(runner.settings, "/asks")
      .then((r) => !stale && setAsks(r.asks))
      .catch((e: Error) => !stale && setErr(e.message));
    const t = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => {
      stale = true;
      clearInterval(t);
    };
  }, [runner.settings, runner.rev.webcode, tick]);

  async function reply(a: Ask, state: "done" | "declined", picked?: string) {
    setBusy(a.id);
    setErr(null);
    try {
      await runnerFetch(runner.settings, `/asks/${a.id}/${state}`, { method: "POST", body: JSON.stringify({ answer: picked ? [picked, draft[a.id]?.trim()].filter(Boolean).join(" · ") : (draft[a.id] ?? "") }) });
      setTick((n) => n + 1);
      onChange?.();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  if (!asks) return err ? <p className="text-xs text-danger">{err}</p> : null;
  const open = asks.filter((a) => a.state === "open");
  const done = asks.filter((a) => a.state !== "open").slice(0, 10);
  if (!open.length && !done.length) return null;

  return (
    <section className="card">
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5">
        <h2 className="text-sm font-medium">부탁함</h2>
        <span className="text-xs text-muted">{open.length ? `AI와 DevHub가 사람에게 부탁한 것 ${open.length}개. 답은 부탁한 AI에게 돌아갑니다.` : "열린 부탁이 없습니다."}</span>
      </header>
      <ul className="divide-y divide-border/70">
        {open.map((a) => (
          <li key={a.id} className="space-y-1.5 px-3 py-2.5">
            <div className="flex flex-wrap items-baseline gap-2">
              <span className={`text-[11px] ${a.blocking ? "text-danger" : "text-warn"}`}>{a.blocking ? "막힘" : "부탁"}</span>
              <span className="text-[11px] text-muted">{KIND[a.kind] ?? a.kind}</span>
              <span className="min-w-0 flex-1 text-sm font-medium">{a.title}</span>
              <span className="text-[11px] text-muted">
                {a.from}
                {a.root ? ` · ${a.root.split(/[\\/]/).pop()}` : ""} · {when(a.at)}
              </span>
            </div>
            <p className="text-xs leading-5">
              <span className="text-muted">왜 </span>
              {a.why}
            </p>
            {a.session && <p className="text-[11px] text-muted">답하면 이 AI의 세션에 바로 입력됩니다.</p>}
            {a.how && (
              <p className="whitespace-pre-wrap text-xs leading-5">
                <span className="text-muted">어떻게 </span>
                {a.how}
              </p>
            )}
            {a.options && a.options.length > 0 && (
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="고를 것">
                {a.options.map((o, i) => (
                  <button key={o} className="btn min-h-9 text-xs" disabled={busy === a.id} onClick={() => void reply(a, "done", o)}>
                    <span className="text-muted">{i + 1}</span> {o}
                  </button>
                ))}
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <input
                className="input min-h-9 min-w-0 flex-1 text-sm"
                aria-label="답"
                placeholder={a.kind === "key" || a.kind === "account" ? "한 일만 적으세요 (키 값은 적지 말고 직접 설정)" : a.options?.length ? "덧붙일 말 (선택, 위에서 고르면 함께 갑니다)" : "답이나 고른 것 (선택)"}
                value={draft[a.id] ?? ""}
                maxLength={2000}
                onChange={(e) => setDraft({ ...draft, [a.id]: e.target.value })}
              />
              <button className="btn btn-primary min-h-9 text-xs" disabled={busy === a.id} onClick={() => void reply(a, "done")}>
                해 둠
              </button>
              <button className="btn min-h-9 text-xs" disabled={busy === a.id} onClick={() => void reply(a, "declined")}>
                안 하기로
              </button>
            </div>
          </li>
        ))}
      </ul>
      {done.length > 0 && (
        <div className="border-t border-border px-3 py-2">
          <button className="text-xs text-muted underline" aria-expanded={past} onClick={() => setPast((v) => !v)}>
            {past ? "지난 부탁 접기" : `지난 부탁 ${done.length}개`}
          </button>
          {past && (
            <ul className="mt-1.5 space-y-1 text-xs">
              {done.map((a) => (
                <li key={a.id} className="text-muted">
                  <span className={a.state === "done" ? "text-ok" : ""}>{a.state === "done" ? "해 줌" : "안 하기로"}</span> · {a.title}
                  {a.answer ? ` → ${a.answer}` : ""} · {a.answeredBy}
                  {a.session ? (a.delivered ? " · 세션에 전달함" : " · 세션이 끝나 전달 못 함(AI가 부탁함에서 읽음)") : ""}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {err && <p className="px-3 pb-2 text-xs text-danger">{err}</p>}
    </section>
  );
}

/** One line above the chat when someone is waiting on the person: so a request is seen without going looking. */
export function AsksBar({ runner, onOpen }: { runner: RunnerApi; onOpen: () => void }) {
  const [open, setOpen] = useState<Ask[]>([]);
  useEffect(() => {
    let stale = false;
    const load = () =>
      runnerFetch<{ asks: Ask[] }>(runner.settings, "/asks")
        .then((r) => !stale && setOpen(r.asks.filter((a) => a.state === "open")))
        .catch(() => undefined);
    void load();
    const t = setInterval(load, 30_000);
    return () => {
      stale = true;
      clearInterval(t);
    };
  }, [runner.settings, runner.rev.webcode]);
  if (!open.length) return null;
  const stuck = open.filter((a) => a.blocking).length;
  return (
    <button className="flex w-full shrink-0 items-center gap-2 border-b border-border px-3 py-2 text-left text-[13px] hover:bg-surface-2" onClick={onOpen}>
      <span className={`shrink-0 text-xs font-medium ${stuck ? "text-danger" : "text-warn"}`}>부탁 {open.length}개{stuck ? ` · 막힘 ${stuck}` : ""}</span>
      <span className="min-w-0 flex-1 truncate text-muted">
        {open[0].from}: {open[0].title}
      </span>
      <span className="shrink-0 text-xs text-accent">답하기</span>
    </button>
  );
}
