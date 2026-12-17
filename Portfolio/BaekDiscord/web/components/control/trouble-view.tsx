"use client";

import { useCallback, useEffect, useState } from "react";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { RepoPicker, useRepos, when } from "./repo-picker";

interface Note {
  id: string;
  title: string;
  state: "open" | "solved";
  tags: string[];
  by: string;
  byKind: "person" | "ai";
  at: number;
  solvedBy: string | null;
  solvedAt: number | null;
  symptom: string;
  environment: string;
  tried: string;
  cause: string;
  fix: string;
}
interface Reply {
  id: string;
  by: string;
  byKind: "person" | "ai";
  kind: "comment" | "proposal" | "reopen";
  at: number;
  text: string;
  cause: string;
}
interface Detail {
  note: Note;
  replies: Reply[];
  similar: Array<{ id: string; title: string; state: string; why: string }>;
}
type Row = Note & { replies: number; why?: string };

const BLANK = { title: "", symptom: "", environment: "", tried: "", cause: "" };
const FIELDS: Array<[keyof typeof BLANK, string, string]> = [
  ["symptom", "증상", "무엇을 했을 때 무엇이 보였나. 오류 글 그대로"],
  ["environment", "환경", "OS, 버전, 브랜치 (선택)"],
  ["tried", "해 본 것", "해 봤는데 안 된 것. 다른 사람과 AI가 되풀이하지 않게 (선택)"],
  ["cause", "짐작하는 원인", "있으면 (선택)"],
];
const SECTIONS: Array<[keyof Note, string]> = [
  ["symptom", "증상"],
  ["environment", "환경"],
  ["tried", "해 본 것"],
  ["cause", "원인"],
  ["fix", "해결"],
];
const WHO = { person: "사람", ai: "AI" } as const;

/** 트러블슈팅 노트: what the team is stuck on, what was tried, and a thread where people and AIs answer. Only people close a note. */
export function TroubleView({ runner }: { runner: RunnerApi }) {
  const { settings, status, info } = runner;
  const { folders } = useRepos(runner);
  const [repo, setRepo] = useState("");
  const cwd = repo || folders[0] || "";
  const [list, setList] = useState<{ cwd: string; notes: Row[]; open: number } | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [query, setQuery] = useState("");
  const [asked, setAsked] = useState("");
  const [writing, setWriting] = useState(false);
  const [form, setForm] = useState(BLANK);
  const [text, setText] = useState("");
  const [closing, setClosing] = useState(false);
  const [cause, setCause] = useState("");
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (status !== "open" || info?.demo || !cwd) return;
    let stale = false;
    runnerFetch<{ notes: Row[]; open: number }>(settings, `/trouble?cwd=${encodeURIComponent(cwd)}&q=${encodeURIComponent(asked)}`)
      .then((r) => {
        if (stale) return;
        setList({ cwd, notes: r.notes, open: r.open });
        setErr(null);
      })
      .catch((e: Error) => !stale && setErr(e.message));
    return () => {
      stale = true;
    };
  }, [status, info?.demo, settings, cwd, asked, tick]);

  const run = useCallback(async (fn: () => Promise<void>) => {
    setBusy(true);
    setSaid(null);
    try {
      await fn();
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, []);

  const show = (d: Detail | null) => {
    setDetail(d);
    setText("");
    setCause("");
    setClosing(false);
  };
  const open = (id: string) => run(async () => show(await runnerFetch<Detail>(settings, `/trouble/${id}?cwd=${encodeURIComponent(cwd)}`)));
  const post = (path: string, body: Record<string, unknown>) =>
    run(async () => {
      show(await runnerFetch<Detail>(settings, path, { method: "POST", body: JSON.stringify({ root: cwd, ...body }) }));
      setTick((n) => n + 1);
    });
  const create = () =>
    run(async () => {
      show(await runnerFetch<Detail>(settings, "/trouble", { method: "POST", body: JSON.stringify({ root: cwd, ...form }) }));
      setForm(BLANK);
      setWriting(false);
      setTick((n) => n + 1);
    });
  const copyTopic = (id: string) =>
    run(async () => {
      const r = await runnerFetch<{ topic: string }>(settings, `/trouble/${id}/topic?cwd=${encodeURIComponent(cwd)}`);
      await navigator.clipboard.writeText(r.topic);
      setSaid("토론 주제를 복사했습니다. 토론방의 주제 칸에 붙여 넣으세요.");
    });

  if (info?.demo) return <p className="card px-3 py-6 text-center text-sm text-muted">데모에서는 트러블슈팅 노트를 쓸 수 없습니다.</p>;
  if (status !== "open") return <p className="card px-3 py-6 text-center text-sm text-muted">러너에 연결되면 표시됩니다</p>;

  const notes = list?.cwd === cwd ? list.notes : null;
  const n = detail?.note;

  return (
    <div className="space-y-3">
      <section className="card space-y-2 px-3 py-3">
        <RepoPicker
          id="trouble-repo"
          value={cwd}
          onChange={(v) => {
            setRepo(v);
            show(null);
          }}
          folders={folders}
        />
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setAsked(query.trim());
            show(null);
          }}
        >
          <input className="input min-h-9 min-w-0 flex-1 text-sm" value={query} placeholder="증상을 적으면 비슷한 노트를 찾습니다" onChange={(e) => setQuery(e.target.value)} />
          <button className="btn min-h-9 text-xs">찾기</button>
          <button type="button" className="btn btn-primary min-h-9 text-xs" disabled={!cwd} onClick={() => setWriting(!writing)}>
            {writing ? "그만 쓰기" : "새 노트"}
          </button>
        </form>
        {said && <p className="text-xs text-ok">{said}</p>}
        {err && <p className="text-xs text-danger">{err}</p>}
      </section>

      {writing && (
        <section className="card space-y-2 px-3 py-3">
          <input className="input min-h-10 w-full text-sm" value={form.title} maxLength={120} placeholder="한 줄 제목" onChange={(e) => setForm({ ...form, title: e.target.value })} />
          {FIELDS.map(([k, label, hint]) => (
            <label key={k} className="block text-xs text-muted">
              {label}
              <textarea className="input mt-1 w-full text-sm" rows={k === "symptom" ? 4 : 2} value={form[k]} placeholder={hint} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />
            </label>
          ))}
          <button className="btn btn-primary min-h-9 text-xs" disabled={busy || !form.title.trim() || !form.symptom.trim()} onClick={() => void create()}>
            노트 남기기
          </button>
          <p className="text-xs text-muted">저장소의 .devhub/trouble에 저장됩니다. 커밋하면 팀원과 팀원의 AI가 읽습니다.</p>
        </section>
      )}

      {n && detail ? (
        <section className="card">
          <header className="border-b border-border px-3 py-2.5">
            <button className="text-xs text-muted underline" onClick={() => show(null)}>
              목록으로
            </button>
            <h3 className="mt-1 break-words text-sm font-medium">{n.title}</h3>
            <p className="mt-0.5 text-xs text-muted">
              {n.by}({WHO[n.byKind]}) · {when(n.at)} · {n.state === "solved" ? `해결 (${n.solvedBy}${n.solvedAt ? `, ${when(n.solvedAt)}` : ""})` : "푸는 중"}
            </p>
          </header>
          <dl className="space-y-2.5 px-3 py-3">
            {SECTIONS.filter(([k]) => n[k]).map(([k, label]) => (
              <div key={k}>
                <dt className="text-xs text-muted">{label}</dt>
                <dd className="whitespace-pre-wrap break-words text-[13px] leading-6">{String(n[k])}</dd>
              </div>
            ))}
          </dl>
          {detail.similar.length > 0 && (
            <div className="border-t border-border px-3 py-2.5">
              <h4 className="text-xs font-medium">비슷한 노트</h4>
              <ul className="mt-1 space-y-1">
                {detail.similar.map((s) => (
                  <li key={s.id} className="text-xs">
                    <button className="text-left underline" onClick={() => void open(s.id)}>
                      {s.title}
                    </button>
                    <span className="text-muted">
                      {" "}
                      · {s.state === "solved" ? "해결됨" : "푸는 중"} · {s.why}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {detail.replies.length > 0 && (
            <ul className="divide-y divide-border border-t border-border">
              {detail.replies.map((r) => (
                <li key={r.id} className="px-3 py-2.5">
                  <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted">
                    <span className="text-foreground">{r.by}</span>
                    {WHO[r.byKind]} · {when(r.at)}
                    {r.kind === "proposal" && <span className="text-warn">해결 제안</span>}
                    {r.kind === "reopen" && <span className="text-warn">다시 열기</span>}
                  </p>
                  <p className="mt-1 whitespace-pre-wrap break-words text-[13px] leading-6">{r.text}</p>
                  {r.cause && <p className="mt-1 whitespace-pre-wrap break-words text-xs text-muted">원인: {r.cause}</p>}
                  {r.kind === "proposal" && n.state === "open" && (
                    <button className="btn mt-1.5 min-h-9 text-xs" disabled={busy} onClick={() => void post(`/trouble/${n.id}/solve`, { reply: r.id })}>
                      이 방법으로 풀렸음
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          <div className="space-y-2 border-t border-border px-3 py-3">
            {closing && <input className="input min-h-9 w-full text-sm" value={cause} placeholder="원인 (알면)" onChange={(e) => setCause(e.target.value)} />}
            <textarea className="input w-full text-sm" rows={3} value={text} placeholder={closing ? "어떻게 풀었나" : n.state === "solved" ? "덧붙일 말이나, 다시 열 이유" : "아는 것, 확인한 것, 물어볼 것"} onChange={(e) => setText(e.target.value)} />
            <div className="flex flex-wrap gap-2">
              {closing ? (
                <>
                  <button className="btn btn-primary min-h-9 text-xs" disabled={busy || !text.trim()} onClick={() => void post(`/trouble/${n.id}/solve`, { fix: text, cause })}>
                    해결로 닫기
                  </button>
                  <button className="btn min-h-9 text-xs" onClick={() => setClosing(false)}>
                    취소
                  </button>
                </>
              ) : (
                <>
                  <button className="btn btn-primary min-h-9 text-xs" disabled={busy || !text.trim()} onClick={() => void post(`/trouble/${n.id}/reply`, { text })}>
                    댓글 남기기
                  </button>
                  {n.state === "open" ? (
                    <button className="btn min-h-9 text-xs" onClick={() => setClosing(true)}>
                      풀었음
                    </button>
                  ) : (
                    <button className="btn min-h-9 text-xs" disabled={busy} onClick={() => void post(`/trouble/${n.id}/reopen`, { text })}>
                      다시 열기
                    </button>
                  )}
                  <button className="btn min-h-9 text-xs" disabled={busy} onClick={() => void copyTopic(n.id)}>
                    토론 주제로 복사
                  </button>
                </>
              )}
            </div>
          </div>
        </section>
      ) : (
        <section className="card">
          <header className="border-b border-border px-3 py-2.5">
            <h3 className="text-sm font-medium">{asked ? `"${asked}"와 비슷한 노트` : `푸는 중 ${list?.cwd === cwd ? list.open : 0}개`}</h3>
          </header>
          {notes?.length === 0 && <p className="px-3 py-4 text-[13px] text-muted">{asked ? "비슷한 노트가 없습니다. 새로 남겨 두면 다음 사람이 찾습니다." : "아직 노트가 없습니다. 막힌 문제를 남기면 팀원과 AI가 함께 풉니다."}</p>}
          <ul className="divide-y divide-border">
            {(notes ?? []).map((x) => (
              <li key={x.id}>
                <button className="flex min-h-11 w-full flex-wrap items-baseline gap-x-2 px-3 py-2 text-left" onClick={() => void open(x.id)}>
                  <span className="min-w-0 flex-1 break-words text-[13px]">{x.title}</span>
                  <span className={`text-xs ${x.state === "solved" ? "text-ok" : "text-warn"}`}>{x.state === "solved" ? "해결" : "푸는 중"}</span>
                  <span className="w-full text-xs text-muted">
                    {x.by}({WHO[x.byKind]}) · {when(x.at)} · 댓글 {x.replies}
                    {x.why ? ` · ${x.why}` : ""}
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
