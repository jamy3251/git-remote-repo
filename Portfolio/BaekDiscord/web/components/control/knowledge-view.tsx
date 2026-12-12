"use client";

import { useCallback, useEffect, useState } from "react";
import type { KnowledgeHit, KnowledgeStatus } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { RepoPicker, useRepos, when } from "./repo-picker";

const KIND: Record<string, string> = { readme: "README", doc: "문서", handoff: "인계", decision: "결정", memory: "팀 기억", report: "보고서", minutes: "회의록", commit: "커밋", worklog: "작업 내역", skill: "스킬", playbook: "난제 사전", wiki: "안내" };

/**
 * 프로젝트 지식: one place to ask what a project already knows (docs, confirmed team memory, decisions,
 * handoffs, reports, minutes, skills, the playbook, commits) and the project's guide page that new
 * people and new AIs read first.
 */
export function KnowledgeView({ runner }: { runner: RunnerApi }) {
  const { settings, status, info } = runner;
  const { folders } = useRepos(runner);
  const [repo, setRepo] = useState("");
  const [st, setSt] = useState<KnowledgeStatus | null>(null);
  const [q, setQ] = useState("");
  const [answer, setAnswer] = useState<{ answer: string; hits: KnowledgeHit[]; by: string } | null>(null);
  const [wiki, setWiki] = useState<string | null>(null);
  const [showWiki, setShowWiki] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const cwd = repo || folders[0] || "";

  const load = useCallback(() => {
    if (!cwd) return;
    runnerFetch<{ markdown: string | null; status: KnowledgeStatus }>(settings, `/knowledge/wiki?cwd=${encodeURIComponent(cwd)}`)
      .then((r) => {
        setSt(r.status);
        setWiki(r.markdown);
        setErr(null);
      })
      .catch((e: Error) => setErr(e.message));
  }, [settings, cwd]);
  useEffect(() => {
    if (status === "open" && !info?.demo) load();
  }, [status, info?.demo, load]);

  async function run<T>(key: string, fn: () => Promise<T>): Promise<T | null> {
    setBusy(key);
    setErr(null);
    try {
      return await fn();
    } catch (e) {
      setErr((e as Error).message);
      return null;
    } finally {
      setBusy(null);
    }
  }

  if (info?.demo) return <p className="card px-3 py-6 text-center text-sm text-muted">데모에서는 프로젝트 지식을 쓸 수 없습니다.</p>;
  if (status !== "open") return <p className="card px-3 py-6 text-center text-sm text-muted">러너에 연결되면 표시됩니다</p>;

  const body = wiki?.replace(/^<!--.*?-->\n?/, "") ?? null;
  return (
    <div className="space-y-3">
      <section className="card">
        <header className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-3 py-2.5">
          <h2 className="text-sm font-medium">프로젝트 지식</h2>
          <span className="text-xs text-muted">문서·팀 기억·결정·인계·보고서·회의록·스킬·난제 사전·커밋에서 찾아 근거와 함께 답합니다.</span>
        </header>
        <div className="space-y-2 px-3 py-2.5">
          <div className="flex gap-2">
            <RepoPicker id="kn-repo" value={repo} onChange={setRepo} folders={folders} />
          </div>
          {st && (
            <p className="text-[11px] text-muted">
              조각 {st.chunks}개 ·{" "}
              {Object.entries(st.byKind)
                .sort((a, b) => b[1] - a[1])
                .map(([k, n]) => `${KIND[k] ?? k} ${n}`)
                .join(" · ")}
              {st.indexedAt ? ` · ${when(st.indexedAt)} 모음` : ""}
              <button className="ml-2 text-accent underline" disabled={busy !== null} onClick={() => void run("re", () => runnerFetch<{ status: KnowledgeStatus }>(settings, "/knowledge/refresh", { method: "POST", body: JSON.stringify({ cwd }) })).then((r) => r && setSt(r.status))}>
                다시 모으기
              </button>
            </p>
          )}
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!q.trim()) return;
              void run("ask", () => runnerFetch<{ answer: string; hits: KnowledgeHit[]; by: string }>(settings, "/knowledge/ask", { method: "POST", body: JSON.stringify({ cwd, question: q }) })).then((r) => r && setAnswer(r));
            }}
          >
            <input className="input min-h-10 min-w-0 flex-1 text-sm" value={q} onChange={(e) => setQ(e.target.value)} placeholder="예: 배포는 언제 하기로 했지? 결제 모듈 규칙은?" />
            <button className="btn btn-primary min-h-10 text-xs" disabled={busy !== null || !cwd || !q.trim()}>
              {busy === "ask" ? "찾는 중…" : "묻기"}
            </button>
          </form>
          {err && <p className="text-xs text-danger">{err}</p>}
        </div>
        {answer && (
          <div className="border-t border-border px-3 py-2.5">
            <p className="whitespace-pre-wrap text-[13px] leading-relaxed">{answer.answer}</p>
            <p className="mt-1 text-[11px] text-muted">{answer.by === "brain" ? "총괄 AI가 아래 조각만 보고 답함" : "판단 엔진 없이 가장 가까운 조각을 보여 줌"}</p>
            <ol className="mt-2 space-y-1.5">
              {answer.hits.map((h, i) => (
                <li key={h.id} className="rounded border border-border/70 px-2 py-1.5 text-xs">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="text-muted">[{i + 1}]</span>
                    <span className="badge">{KIND[h.kind] ?? h.kind}</span>
                    <span className="font-medium">{h.title}</span>
                    <span className="truncate font-mono text-[11px] text-muted">{h.ref}</span>
                  </div>
                  <details>
                    <summary className="cursor-pointer text-[11px] text-accent">내용</summary>
                    <pre className="mt-1 whitespace-pre-wrap text-[12px] text-foreground/90">{h.text}</pre>
                  </details>
                </li>
              ))}
            </ol>
          </div>
        )}
      </section>

      <section className="card">
        <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5">
          <h2 className="text-sm font-medium">안내 페이지</h2>
          <span className="text-xs text-muted">.devhub/wiki.md · 새 사람과 새 AI가 처음 읽는 페이지. 커밋하면 팀이 같이 봅니다.</span>
          {st?.wikiAt && (
            <span className={`text-[11px] ${st.commitsSinceWiki >= 30 ? "text-warn" : "text-muted"}`}>
              {when(st.wikiAt)} · {st.wikiBy === "brain" ? "총괄 AI" : "규칙"} · 그 뒤 커밋 {st.commitsSinceWiki}개
            </span>
          )}
          <button className="btn ml-auto min-h-9 text-xs" disabled={busy !== null || !cwd} onClick={() => void run("wiki", () => runnerFetch<{ markdown: string; status: KnowledgeStatus }>(settings, "/knowledge/wiki", { method: "POST", body: JSON.stringify({ cwd }) })).then((r) => r && (setWiki(r.markdown), setSt(r.status), setShowWiki(true)))}>
            {busy === "wiki" ? "쓰는 중… (1분쯤)" : body ? "다시 쓰기" : "만들기"}
          </button>
        </header>
        {body ? (
          <div className="px-3 py-2.5">
            <button className="text-[11px] text-accent underline" onClick={() => setShowWiki((v) => !v)}>
              {showWiki ? "접기" : "펼치기"}
            </button>
            {showWiki && <Markdown text={body} />}
          </div>
        ) : (
          <p className="px-3 py-3 text-xs text-muted">아직 없습니다. 만들기를 누르면 자료에서 목적·구조·결정·자주 막히는 곳·용어·진행 중인 일을 정리합니다.</p>
        )}
      </section>
    </div>
  );
}

/** Headings, bullets and paragraphs only: enough for the guide page and minutes, no HTML from text. */
export function Markdown({ text }: { text: string }) {
  const out: React.ReactNode[] = [];
  let list: string[] = [];
  const flush = (k: number) => {
    if (!list.length) return;
    out.push(
      <ul key={`l${k}`} className="my-1 list-disc space-y-0.5 pl-5">
        {list.map((l, i) => (
          <li key={i}>{l}</li>
        ))}
      </ul>,
    );
    list = [];
  };
  text.split("\n").forEach((line, i) => {
    const h = /^(#{1,4})\s+(.*)/.exec(line);
    const b = /^\s*[-*]\s+(.*)/.exec(line);
    if (b) {
      list.push(b[1]);
      return;
    }
    flush(i);
    if (h) out.push(h[1].length <= 1 ? <h3 key={i} className="mt-3 text-sm font-semibold">{h[2]}</h3> : <h4 key={i} className="mt-3 text-[13px] font-semibold">{h[2]}</h4>);
    else if (line.startsWith(">")) out.push(<p key={i} className="my-1 border-l-2 border-border pl-2 text-xs text-muted">{line.replace(/^>\s?/, "")}</p>);
    else if (line.trim() && !line.startsWith("<!--")) out.push(<p key={i} className="my-1">{line}</p>);
  });
  flush(-1);
  return <div className="mt-1 text-[13px] leading-relaxed">{out}</div>;
}
