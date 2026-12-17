"use client";

import { useEffect, useState } from "react";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { RepoPicker, useGuest, useRepos, when } from "./repo-picker";
import { AgendaForm, type Draft } from "./agenda-view";

interface Gap {
  topic: string;
  kind: "same" | "differs" | "unclear";
  views: Array<{ who: string; view: string }>;
  why: string;
  item: string | null;
}
interface Compare {
  by: "ai" | "rule";
  people: string[];
  gaps: Gap[];
}
interface Round {
  id: string;
  at: number;
  by: string;
  questions: string[];
  state: "open" | "closed";
  answered: string[];
  waiting: string[];
  mine: { answers: string[] } | null;
  answers: Array<{ who: string; answers: string[] }> | null;
  compare: Compare | null;
}
interface Idea {
  title: string;
  why: string;
  item: string | null;
  fit: "inside" | "extends";
  first: string;
}
type Ideas = { at: number; ideas: Idea[] };
const KIND: Record<Gap["kind"], { text: string; cls: string }> = {
  same: { text: "같은 그림", cls: "text-ok" },
  differs: { text: "다른 그림", cls: "text-danger" },
  unclear: { text: "알 수 없음", cls: "text-muted" },
};

function Gaps({ c, onAgenda }: { c: Compare; onAgenda: (g: Gap) => void }) {
  return (
    <div className="space-y-2">
      {c.by === "rule" && <p className="text-xs text-warn">판단 AI 없이 나란히 놓기만 했습니다.</p>}
      {c.gaps.map((g, i) => (
        <div key={i} className="space-y-1 rounded border border-border p-2">
          <p>
            <span className={`text-xs ${KIND[g.kind].cls}`}>{KIND[g.kind].text}</span> {g.topic}
            {g.item && <span className="text-xs text-danger"> · 확정 기획 {g.item}과 다른 답이 있음</span>}
          </p>
          {g.views.map((v) => (
            <p key={v.who} className="whitespace-pre-wrap break-words text-xs">
              <span className="font-medium">{v.who}</span> {v.view}
            </p>
          ))}
          {g.why && <p className="text-xs text-muted">{g.why}</p>}
          {g.kind !== "same" && (
            <button className="btn min-h-9 text-xs" onClick={() => onAgenda(g)}>
              안건으로 올리기
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

/** 생각 맞추기: everyone answers the same questions alone, then the answers are laid side by side. */
export function SyncView({ runner }: { runner: RunnerApi }) {
  const { settings, status, info } = runner;
  const { folders } = useRepos(runner);
  const guest = useGuest();
  const [repo, setRepo] = useState("");
  const cwd = repo || folders[0] || "";
  const [rounds, setRounds] = useState<Round[] | null>(null);
  const [ideas, setIdeas] = useState<Ideas | null>(null);
  const [people, setPeople] = useState<string[]>([]);
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const [custom, setCustom] = useState("");
  const [dir, setDir] = useState<{ compare: Compare | null; note?: string } | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (status !== "open" || info?.demo || !cwd) return;
    let stale = false;
    const q = `cwd=${encodeURIComponent(cwd)}`;
    void Promise.all([runnerFetch<{ rounds: Round[]; ideas: Ideas | null }>(settings, `/sync?${q}`), runnerFetch<{ people: string[] }>(settings, `/charter?${q}`)])
      .then(([s, c]) => {
        if (stale) return;
        setRounds(s.rounds);
        setIdeas(s.ideas);
        setPeople(c.people);
        setErr(null);
      })
      .catch((e: Error) => !stale && setErr(e.message));
    return () => {
      stale = true;
    };
  }, [status, info?.demo, settings, cwd, tick]);

  async function act<T>(key: string, path: string, body: unknown = {}): Promise<T | null> {
    setBusy(key);
    setErr(null);
    setNote(null);
    try {
      const r = await runnerFetch<T>(settings, path, { method: "POST", body: JSON.stringify({ root: cwd, ...(body as object) }) });
      setTick((n) => n + 1);
      return r;
    } catch (e) {
      setErr((e as Error).message);
      return null;
    } finally {
      setBusy(null);
    }
  }
  // Each person's own answer is the first draft of the options.
  const toAgenda = (g: Gap) =>
    setDraft({ title: g.topic, why: g.why, options: g.views.slice(0, 6).map((v) => ({ label: v.view.slice(0, 200) })), recommended: null, about: g.item, source: { kind: "sync", ref: null } });
  const ideaAgenda = (i: Idea) =>
    setDraft({ title: `${i.title}: 할까?`, why: i.why, options: [{ label: i.title }, { label: "지금은 하지 않는다" }], recommended: null, source: { kind: "insight", ref: null } });

  return (
    <div className="space-y-3 text-sm">
      <div className="flex">
        <RepoPicker id="sync-repo" value={cwd} onChange={setRepo} folders={folders} />
      </div>
      {draft && (
        <AgendaForm
          key={draft.title}
          runner={runner}
          cwd={cwd}
          people={people}
          draft={draft}
          onDone={(ok) => {
            setDraft(null);
            if (ok) setNote("안건을 올렸습니다");
          }}
        />
      )}

      <section className="space-y-2 rounded border border-border p-3">
        <h3 className="font-medium">같은 질문에 각자 답하기</h3>
        <p className="text-xs text-muted">먼저 답한 사람의 글은 내가 답한 뒤에 보입니다. 질문을 비우면 기본 질문 다섯 개를 씁니다.</p>
        <textarea className="input min-h-16 w-full text-xs" aria-label="질문" placeholder="질문 (한 줄에 하나, 비워도 됨)" value={custom} onChange={(e) => setCustom(e.target.value)} />
        <button
          className="btn min-h-10 text-xs"
          disabled={busy !== null}
          onClick={async () => {
            if (await act("start", "/sync", { questions: custom.split("\n") })) setCustom("");
          }}
        >
          새로 시작
        </button>
        {rounds?.map((r) => {
          const mine = answers[r.id] ?? r.mine?.answers ?? r.questions.map(() => "");
          return (
            <details key={r.id} className="rounded border border-border p-3" open={r.state === "open" && !r.mine}>
              <summary className="cursor-pointer">
                {when(r.at)} · {r.by} · 답 {r.answered.length}명
                {r.waiting.length > 0 && <span className="text-muted"> · 기다림 {r.waiting.join(", ")}</span>}
                {r.state === "closed" && <span className="text-muted"> · 닫힘</span>}
              </summary>
              {r.state === "open" && (
                <div className="mt-2 space-y-2">
                  {r.questions.map((q, i) => (
                    <label key={i} className="block space-y-1">
                      <span className="text-xs">{q}</span>
                      <textarea className="input min-h-12 w-full" value={mine[i] ?? ""} onChange={(e) => setAnswers({ ...answers, [r.id]: r.questions.map((_, j) => (j === i ? e.target.value : (mine[j] ?? ""))) })} />
                    </label>
                  ))}
                  <div className="flex flex-wrap gap-2">
                    <button className="btn btn-primary min-h-10 text-xs" disabled={busy !== null || !mine.some((m) => m.trim())} onClick={() => void act("answer", `/sync/${r.id}/answer`, { answers: mine })}>
                      {r.mine ? "답 고치기" : "답 내기"}
                    </button>
                    <button className="btn min-h-10 text-xs" disabled={busy !== null || !r.mine || r.answered.length < 2} onClick={() => void act("compare", `/sync/${r.id}/compare`)}>
                      {busy === "compare" ? "비교하는 중" : "비교하기"}
                    </button>
                    <button className={guest ? "hidden" : "btn min-h-10 text-xs"} disabled={busy !== null} onClick={() => void act("close", `/sync/${r.id}/close`)}>
                      닫기
                    </button>
                  </div>
                </div>
              )}
              {r.compare ? (
                <div className="mt-3">
                  <Gaps c={r.compare} onAgenda={toAgenda} />
                </div>
              ) : (
                r.answers?.map((a) => (
                  <div key={a.who} className="mt-2 text-xs">
                    <p className="font-medium">{a.who}</p>
                    {r.questions.map((q, i) => (
                      <p key={i} className="break-words">
                        <span className="text-muted">{q}</span> {a.answers[i] || "(답 없음)"}
                      </p>
                    ))}
                  </div>
                ))
              )}
            </details>
          );
        })}
      </section>

      <section className={guest ? "hidden" : "space-y-2 rounded border border-border p-3"}>
        <h3 className="font-medium">요즘 AI에게 시키는 방향 비교</h3>
        <p className="text-xs text-muted">인계 기록과 지금 도는 작업의 목표를 사람마다 모아, 서로 다른 곳으로 가고 있는지 봅니다.</p>
        <button className="btn min-h-10 text-xs" disabled={busy !== null} onClick={async () => setDir(await act("dir", "/sync/directions"))}>
          {busy === "dir" ? "비교하는 중" : "비교하기"}
        </button>
        {dir?.note && <p className="text-xs text-muted">{dir.note}</p>}
        {dir?.compare && <Gaps c={dir.compare} onAgenda={toAgenda} />}
      </section>

      <section className={guest ? "hidden" : "space-y-2 rounded border border-border p-3"}>
        <h3 className="font-medium">기준에서 나온 제안</h3>
        <p className="text-xs text-muted">확정 기획을 지키면서 더 좋게 할 것을 제안합니다. 기획을 넓히는 제안은 안건으로 정합니다.</p>
        <button className="btn min-h-10 text-xs" disabled={busy !== null} onClick={() => void act("ideas", "/sync/insights")}>
          {busy === "ideas" ? "생각하는 중" : ideas ? "다시 제안받기" : "제안받기"}
        </button>
        {ideas?.ideas.map((i, n) => (
          <div key={n} className="space-y-1 rounded border border-border p-2">
            <p>
              <span className={`text-xs ${i.fit === "inside" ? "text-ok" : "text-warn"}`}>{i.fit === "inside" ? `${i.item} 안에서` : "기획을 넓힘"}</span> {i.title}
            </p>
            <p className="text-xs text-muted">{i.why}</p>
            {i.first && <p className="text-xs">첫걸음: {i.first}</p>}
            <button className="btn min-h-9 text-xs" onClick={() => ideaAgenda(i)}>
              안건으로 올리기
            </button>
          </div>
        ))}
      </section>
      {note && <p className="text-xs text-ok">{note}</p>}
      {err && <p className="text-xs text-danger">{err}</p>}
    </div>
  );
}
