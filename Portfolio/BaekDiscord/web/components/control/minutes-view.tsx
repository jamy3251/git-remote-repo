"use client";

import { useDraft } from "@/lib/use-draft";
import { useCallback, useEffect, useState } from "react";
import type { MeetingMinutes } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { RepoPicker, useRepos, when } from "./repo-picker";

type Debate = { id: string; topic: string; state: string; cwd: string; updatedAt: number };

/**
 * 회의록: a debate, a work-room conversation or pasted text becomes minutes with decisions, action
 * items (with owners, tick when done) and open questions. Decisions go to team memory as proposals.
 */
export function MinutesView({ runner }: { runner: RunnerApi }) {
  const { settings, status, info } = runner;
  const { folders } = useRepos(runner);
  const [repo, setRepo] = useState("");
  const [list, setList] = useState<MeetingMinutes[]>([]);
  const [debates, setDebates] = useState<Debate[]>([]);
  const [from, setFrom] = useState<"debate" | "crew" | "text">("text");
  const [ref, setRef] = useState("");
  const [text, setText] = useDraft("minutes:text");
  const [title, setTitle] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const cwd = repo || folders[0] || "";

  const load = useCallback(() => {
    if (!cwd) return;
    runnerFetch<{ minutes: MeetingMinutes[] }>(settings, `/minutes?cwd=${encodeURIComponent(cwd)}`)
      .then((r) => {
        setList(r.minutes);
        setErr(null);
      })
      .catch((e: Error) => setErr(e.message));
  }, [settings, cwd]);
  useEffect(() => {
    if (status !== "open" || info?.demo) return;
    load();
    runnerFetch<{ debates: Debate[] }>(settings, "/debates")
      .then((r) => setDebates(r.debates.filter((d) => d.state === "done" || d.state === "stopped")))
      .catch(() => undefined);
  }, [status, info?.demo, load, settings]);

  async function write() {
    setBusy("write");
    setErr(null);
    try {
      const r = await runnerFetch<{ minutes: MeetingMinutes }>(settings, "/minutes", { method: "POST", body: JSON.stringify({ cwd, from, ref, text, title }) });
      setText("");
      setTitle("");
      setOpenId(r.minutes.id);
      load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function tick(m: MeetingMinutes, index: number, done: boolean) {
    try {
      await runnerFetch(settings, `/minutes/${m.id}/action`, { method: "POST", body: JSON.stringify({ cwd: m.root, index, done }) });
      load();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  if (info?.demo) return <p className="card px-3 py-6 text-center text-sm text-muted">데모에서는 회의록을 쓸 수 없습니다.</p>;
  if (status !== "open") return <p className="card px-3 py-6 text-center text-sm text-muted">러너에 연결되면 표시됩니다</p>;

  return (
    <div className="space-y-3">
      <section className="card">
        <header className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-3 py-2.5">
          <h2 className="text-sm font-medium">회의록</h2>
          <span className="text-xs text-muted">결정·할 일·남은 질문으로 정리합니다. 결정은 팀 기억 제안이 되고, 다른 사람이 확인하면 AI들이 따릅니다.</span>
        </header>
        <div className="space-y-2 px-3 py-2.5">
          <div className="flex gap-2">
            <RepoPicker id="mt-repo" value={repo} onChange={setRepo} folders={folders} />
          </div>
          <div className="flex flex-wrap gap-1.5 text-xs">
            {(
              [
                ["text", "붙여 넣기"],
                ["debate", "토론에서"],
                ["crew", "작업반 대화에서"],
              ] as const
            ).map(([k, label]) => (
              <button key={k} className={`btn min-h-8 text-xs ${from === k ? "btn-primary" : ""}`} onClick={() => setFrom(k)}>
                {label}
              </button>
            ))}
          </div>
          {from === "debate" && (
            <select className="input min-h-10 w-full text-sm" value={ref} onChange={(e) => setRef(e.target.value)}>
              <option value="">끝난 토론 고르기</option>
              {debates.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.topic.slice(0, 60)} · {when(d.updatedAt)}
                </option>
              ))}
            </select>
          )}
          {from === "text" && <textarea className="input min-h-32 w-full text-sm" value={text} onChange={(e) => setText(e.target.value)} placeholder={"이름: 말 형식이면 말한 사람이 잡힙니다.\nAlice: 다음 주부터 리뷰는 둘이 보기로 했습니다.\nClaude: 제가 규칙 파일을 고치겠습니다."} />}
          {from === "crew" && <p className="text-xs text-muted">위 폴더의 작업반 대화(사람·반장·AI가 나눈 말)를 정리합니다.</p>}
          <div className="flex gap-2">
            <input className="input min-h-10 min-w-0 flex-1 text-sm" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="회의 제목 (선택)" />
            <button className="btn btn-primary min-h-10 text-xs" disabled={busy !== null || (from === "debate" ? !ref : from === "text" ? !text.trim() || !cwd : !cwd)} onClick={() => void write()}>
              {busy === "write" ? "정리 중…" : "회의록 쓰기"}
            </button>
          </div>
          {err && <p className="text-xs text-danger">{err}</p>}
        </div>
      </section>

      <section className="card">
        <header className="border-b border-border px-3 py-2.5">
          <h2 className="text-sm font-medium">지난 회의록</h2>
        </header>
        <ul className="divide-y divide-border/70">
          {list.length === 0 && <li className="px-3 py-3 text-xs text-muted">아직 없습니다.</li>}
          {list.map((m) => {
            const openActs = m.actions.filter((a) => !a.done).length;
            return (
              <li key={m.id} className="px-3 py-2">
                <button className="flex w-full items-baseline gap-2 text-left text-[13px]" onClick={() => setOpenId(openId === m.id ? null : m.id)}>
                  <span className="min-w-0 flex-1 truncate font-medium">{m.title}</span>
                  <span className="text-[11px] text-muted">
                    결정 {m.decisions.length} · 할 일 {openActs}/{m.actions.length}
                  </span>
                  <span className="text-[11px] text-muted">{when(m.at)}</span>
                </button>
                {openId === m.id && (
                  <div className="mt-2 space-y-2 text-[13px]">
                    <p className="text-[11px] text-muted">
                      참석 {m.participants.map((p) => (p.kind === "ai" ? `${p.name}(AI)` : p.name)).join(", ")} · {m.writtenBy === "brain" ? "총괄 AI 정리" : "규칙 정리"} · .devhub/minutes/{m.id}.md
                    </p>
                    <Block title="결정" items={m.decisions} />
                    <div>
                      <h4 className="text-xs font-medium">할 일</h4>
                      {m.actions.length === 0 && <p className="text-xs text-muted">없음</p>}
                      <ul className="mt-1 space-y-1">
                        {m.actions.map((a, i) => (
                          <li key={i}>
                            <label className="flex items-start gap-2">
                              <input type="checkbox" className="mt-1" checked={a.done} onChange={(e) => void tick(m, i, e.target.checked)} />
                              <span className={a.done ? "text-muted line-through" : ""}>
                                {a.text}
                                {a.owner && <span className="text-muted"> · {a.owner}</span>}
                                {a.due && <span className="text-muted"> · {a.due}</span>}
                              </span>
                            </label>
                          </li>
                        ))}
                      </ul>
                    </div>
                    <Block title="남은 질문" items={m.questions} />
                    {m.discussion.length > 0 && (
                      <details>
                        <summary className="cursor-pointer text-xs text-accent">오간 이야기</summary>
                        <ul className="mt-1 list-disc pl-5 text-xs">
                          {m.discussion.map((d, i) => (
                            <li key={i}>
                              {d.point}
                              {d.who.length > 0 && <span className="text-muted"> ({d.who.join(", ")})</span>}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                    {m.memoryProposals.length > 0 && <p className="text-[11px] text-muted">결정 {m.memoryProposals.length}개를 팀 기억으로 제안했습니다. ‘팀 기억’에서 다른 사람이 확인하세요.</p>}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

function Block({ title, items }: { title: string; items: string[] }) {
  return (
    <div>
      <h4 className="text-xs font-medium">{title}</h4>
      {items.length ? (
        <ul className="mt-1 list-disc space-y-0.5 pl-5">
          {items.map((x, i) => (
            <li key={i}>{x}</li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted">없음</p>
      )}
    </div>
  );
}
