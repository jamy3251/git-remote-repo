"use client";

import { useEffect, useState } from "react";
import type { ResearchRun, ResearchSource } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { useDraft } from "@/lib/use-draft";
import { RepoPicker, useRepos, when } from "./repo-picker";

type Item = Pick<ResearchRun, "id" | "purpose" | "root" | "depth" | "state" | "step" | "progress" | "startedAt" | "endedAt" | "by" | "previous"> & { sources: number; questions: number };

const ORIGIN: Record<string, string> = { project: "이 프로젝트", "other-project": "내 다른 프로젝트", web: "웹(AI 검색)", openalex: "학술(OpenAlex)", arxiv: "논문(arXiv)", github: "GitHub", hn: "Hacker News", wikipedia: "위키백과", npm: "npm" };
const KIND: Record<string, string> = { local: "우리 현황", similar: "비슷한 것", tech: "기술", paper: "연구", risk: "위험", users: "사용자", concept: "개념" };
const CONF: Record<string, { t: string; c: string }> = { high: { t: "확신 높음", c: "text-ok" }, mid: { t: "확신 보통", c: "text-foreground" }, low: { t: "확신 낮음", c: "text-warn" } };

/**
 * 목적 맞춤 조사: write what the project is for; the runner plans questions, gathers from sources
 * that suit each one (the project's own knowledge and other projects too), and writes answers whose
 * every claim is checked against the source it cites.
 */
export function ResearchView({ runner }: { runner: RunnerApi }) {
  const { settings, status, info } = runner;
  const { folders } = useRepos(runner);
  const [repo, setRepo] = useState("");
  const [purpose, setPurpose, clearPurpose] = useDraft("research:purpose");
  const [depth, setDepth] = useState<"quick" | "deep">("quick");
  const [list, setList] = useState<Item[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [run, setRun] = useState<ResearchRun | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const cwd = repo || folders[0] || "";

  useEffect(() => {
    if (status !== "open" || info?.demo) return;
    let stale = false;
    void runnerFetch<{ runs: Item[] }>(settings, "/research")
      .then((r) => !stale && setList(r.runs))
      .catch(() => undefined);
    return () => {
      stale = true;
    };
  }, [settings, status, info?.demo, tick]);

  // The open run: poll while it is running.
  useEffect(() => {
    if (!openId || status !== "open") return;
    let stale = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const read = () =>
      runnerFetch<{ run: ResearchRun }>(settings, `/research/${openId}`)
        .then((r) => {
          if (stale) return;
          setRun(r.run);
          if (r.run.state === "running") timer = setTimeout(read, 1500);
          else setTick((n) => n + 1);
        })
        .catch((e: Error) => !stale && setErr(e.message));
    void read();
    return () => {
      stale = true;
      if (timer) clearTimeout(timer);
    };
  }, [openId, settings, status]);

  async function start(previous?: ResearchRun) {
    setBusy(true);
    setErr(null);
    try {
      const body = previous ? { purpose: previous.purpose, cwd: previous.root ?? undefined, depth: previous.depth, previous: previous.id } : { purpose, cwd: cwd || undefined, depth };
      const r = await runnerFetch<{ run: ResearchRun }>(settings, "/research", { method: "POST", body: JSON.stringify(body) });
      setRun(r.run);
      setOpenId(r.run.id);
      setTick((n) => n + 1);
      if (!previous) clearPurpose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (info?.demo) return <p className="text-sm text-muted">데모에서는 조사할 수 없습니다.</p>;
  if (status !== "open") return <p className="text-sm text-muted">러너에 연결되면 표시됩니다</p>;

  return (
    <div className="space-y-3">
      <div className="card space-y-2 p-3">
        <label className="block text-xs text-muted" htmlFor="research-purpose">
          프로젝트의 목적: 누구의 어떤 문제를 무엇으로 풀려는지 한두 문장
        </label>
        <textarea
          id="research-purpose"
          className="input min-h-20 w-full text-sm"
          value={purpose}
          onChange={(e) => setPurpose(e.target.value)}
          placeholder="예) 여러 AI 코딩 에이전트가 만든 변경을 사람이 검토·승인한 뒤 커밋하게 하는 관제 도구. 한국 소규모 개발팀 대상"
        />
        <div className="flex flex-wrap items-center gap-2">
          <RepoPicker id="research-repo" value={cwd} onChange={setRepo} folders={folders} />
          <div className="flex rounded-md border border-border p-0.5 text-xs" role="group" aria-label="깊이">
            {(["quick", "deep"] as const).map((k) => (
              <button key={k} className={`rounded px-2.5 py-1.5 ${depth === k ? "bg-surface-2 text-foreground" : "text-muted"}`} onClick={() => setDepth(k)}>
                {k === "quick" ? "빠르게(1~2분)" : "깊게(웹 AI 검색 포함, 5분 안팎)"}
              </button>
            ))}
          </div>
          <button className="btn btn-primary ml-auto min-h-9 text-xs" disabled={busy || purpose.trim().length < 8} onClick={() => void start()}>
            조사 시작
          </button>
        </div>
        <p className="text-[11px] leading-5 text-muted">
          검색어만 바깥 검색 서비스(OpenAlex, arXiv, GitHub, Hacker News, 위키백과, npm)로 갑니다. 이메일·경로·비밀값은 빼고 보냅니다. 깊게는 이 PC의 Claude Code가 웹 검색을 해서 토큰을 더 씁니다.
        </p>
        {err && <p className="text-xs text-danger">{err}</p>}
      </div>

      {run && <RunView run={run} onRerun={() => void start(run)} busy={busy} />}

      {list.length > 0 && (
        <section className="card">
          <h3 className="border-b border-border px-3 py-2 text-sm font-medium">지난 조사</h3>
          <ul className="divide-y divide-border/70">
            {list.map((r) => (
              <li key={r.id}>
                <button className={`flex w-full items-baseline gap-2 px-3 py-2 text-left text-[13px] ${openId === r.id ? "bg-surface-2" : ""}`} onClick={() => setOpenId(r.id)}>
                  <span className="min-w-0 flex-1 truncate">{r.purpose.split("\n")[0]}</span>
                  <span className="shrink-0 text-[11px] text-muted">
                    {r.state === "running" ? `${Math.round(r.progress * 100)}%` : r.state === "error" ? "실패" : `자료 ${r.sources}`} · {r.depth === "deep" ? "깊게" : "빠르게"} · {when(r.startedAt)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function RunView({ run, onRerun, busy }: { run: ResearchRun; onRerun: () => void; busy: boolean }) {
  const [onlyNew, setOnlyNew] = useState(false);
  const byN = new Map(run.sources.map((s) => [s.n, s]));
  if (run.state === "running")
    return (
      <section className="card p-3">
        <p className="text-sm">{run.step}</p>
        <div className="mt-2 h-1.5 rounded-sm bg-border" role="progressbar" aria-valuenow={Math.round(run.progress * 100)} aria-valuemin={0} aria-valuemax={100}>
          <div className="h-1.5 rounded-sm bg-accent transition-all" style={{ width: `${Math.round(run.progress * 100)}%` }} />
        </div>
        {run.questions.length > 0 && (
          <ul className="mt-3 space-y-1 text-xs text-muted">
            {run.questions.map((q) => (
              <li key={q.id}>
                <span className="text-foreground">{KIND[q.kind]}</span> {q.text}
              </li>
            ))}
          </ul>
        )}
      </section>
    );
  if (run.state === "error") return <p className="card p-3 text-xs text-danger">조사 실패: {run.error}</p>;
  const newCount = run.sources.filter((s) => s.isNew).length;
  return (
    <div className="space-y-3">
      <section className="card p-3">
        <div className="flex flex-wrap items-baseline gap-2">
          <h3 className="text-sm font-medium">요약</h3>
          <span className="text-[11px] text-muted">
            {run.by === "brain" ? "AI가 질문을 짜고 자료 번호를 달아 씀" : "AI 없이 모은 자료"} · 자료 {run.sources.length}건{run.previous ? ` · 지난번보다 새 자료 ${newCount}건` : ""}
          </span>
          <button className="btn ml-auto min-h-8 text-xs" disabled={busy} onClick={onRerun}>
            다시 조사(새 자료 표시)
          </button>
        </div>
        <p className="mt-2 text-[13px] leading-6">{run.summary}</p>
        {run.assumptions.length > 0 && <p className="mt-2 text-[11px] leading-5 text-muted">가정: {run.assumptions.join(" / ")}</p>}
        {run.failures.length > 0 && <p className="mt-1 text-[11px] text-warn">닿지 못한 출처: {run.failures.map((f) => `${ORIGIN[f.origin] ?? f.origin}(${f.error})`).join(", ")}. 자료가 적다고 없는 것은 아닙니다.</p>}
      </section>

      {run.questions.map((q) => {
        const a = run.answers.find((x) => x.question === q.id);
        return (
          <section key={q.id} className="card p-3">
            <p className="text-[11px] text-muted">
              {KIND[q.kind]} · <span className={CONF[a?.confidence ?? "low"].c}>{CONF[a?.confidence ?? "low"].t}</span>
              {q.why ? ` · ${q.why}` : ""}
            </p>
            <h4 className="mt-0.5 text-[13px] font-medium leading-5">{q.text}</h4>
            <ul className="mt-2 space-y-1.5 text-[13px] leading-6">
              {(a?.claims ?? []).map((c, i) => (
                <li key={i} className="flex gap-2">
                  <span className={`mt-2 h-1.5 w-1.5 shrink-0 rounded-full ${c.check === "ok" ? "bg-ok" : c.check === "weak" ? "bg-warn" : "bg-danger"}`} aria-hidden />
                  <span>
                    {c.text}{" "}
                    {c.cites.map((n) => (
                      <Cite key={n} s={byN.get(n)} n={n} />
                    ))}
                    {c.check !== "ok" && <span className="ml-1 text-[11px] text-warn">{c.check === "weak" ? "근거 약함" : "근거 없음"}</span>}
                  </span>
                </li>
              ))}
            </ul>
            {(a?.gaps ?? []).length > 0 && (
              <ul className="mt-2 space-y-0.5 text-[11px] text-muted">
                {a!.gaps.map((g) => (
                  <li key={g}>더 찾을 것: {g}</li>
                ))}
              </ul>
            )}
          </section>
        );
      })}

      {(run.contradictions.length > 0 || run.nextActions.length > 0) && (
        <section className="card grid gap-3 p-3 sm:grid-cols-2">
          {run.nextActions.length > 0 && (
            <div>
              <h4 className="text-xs font-medium">다음에 할 일</h4>
              <ol className="mt-1 list-decimal space-y-1 pl-4 text-[13px] leading-6">
                {run.nextActions.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ol>
            </div>
          )}
          {run.contradictions.length > 0 && (
            <div>
              <h4 className="text-xs font-medium">자료끼리 다른 점</h4>
              <ul className="mt-1 list-disc space-y-1 pl-4 text-[13px] leading-6">
                {run.contradictions.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      <section className="card">
        <header className="flex items-center gap-2 border-b border-border px-3 py-2">
          <h3 className="text-sm font-medium">자료</h3>
          {run.previous && (
            <label className="ml-auto flex items-center gap-1 text-[11px] text-muted">
              <input type="checkbox" checked={onlyNew} onChange={(e) => setOnlyNew(e.target.checked)} />새 자료만
            </label>
          )}
        </header>
        <ol className="divide-y divide-border/60">
          {run.sources
            .filter((s) => !onlyNew || s.isNew)
            .map((s) => (
              <li key={s.n} id={`src-${run.id}-${s.n}`} className="px-3 py-2 text-[13px]">
                <div className="flex items-baseline gap-2">
                  <span className="w-6 shrink-0 text-right text-[11px] text-muted">{s.n}</span>
                  {s.url.startsWith("http") ? (
                    <a href={s.url} target="_blank" rel="noreferrer noopener" className="min-w-0 flex-1 truncate text-accent underline-offset-2 hover:underline">
                      {s.title}
                    </a>
                  ) : (
                    <span className="min-w-0 flex-1 truncate">{s.title}</span>
                  )}
                  {s.isNew && <span className="shrink-0 text-[11px] text-ok">새 자료</span>}
                  <span className="shrink-0 text-[11px] text-muted">
                    {ORIGIN[s.origin] ?? s.origin}
                    {s.at ? ` · ${new Date(s.at).getFullYear()}` : ""}
                    {s.weight ? ` · ${s.origin === "github" ? "별" : s.origin === "openalex" ? "인용" : "점수"} ${s.weight.toLocaleString("ko-KR")}` : ""}
                  </span>
                </div>
                {s.snippet && <p className="mt-0.5 line-clamp-2 pl-8 text-xs leading-5 text-muted">{s.snippet}</p>}
              </li>
            ))}
        </ol>
      </section>
    </div>
  );
}

function Cite({ s, n }: { s: ResearchSource | undefined; n: number }) {
  return (
    <a
      href={s ? `#src-${n}` : undefined}
      onClick={(e) => {
        e.preventDefault();
        document.querySelector(`[id$="-${n}"][id^="src-"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      }}
      title={s ? `${s.title} (${ORIGIN[s.origin] ?? s.origin})` : "없는 자료"}
      className="mr-0.5 rounded bg-surface-2 px-1 text-[11px] text-muted hover:text-foreground"
    >
      {n}
    </a>
  );
}
