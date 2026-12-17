"use client";

import { useEffect, useState } from "react";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { RepoPicker, useRepos, when } from "./repo-picker";

interface WhyCommit {
  sha: string;
  committed: boolean;
  author: string;
  at: number;
  subject: string;
  body: string;
  lines: number;
  reviewers: string[];
  reportId: string | null;
  report: { id: string; title: string; summary: string; status: string; file: { what: string; why: string } | null; reviewers: string[] } | null;
}
interface BranchRow {
  name: string;
  kind: "local" | "remote";
  current: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
  gone: boolean;
  merged: boolean;
  stale: boolean;
  lastAt: number;
  lastSubject: string;
  advice: string[];
  canDelete: boolean;
}
interface Board {
  base: string | null;
  current: string | null;
  rows: BranchRow[];
}
interface Tag {
  name: string;
  at: number;
  sha: string;
}
interface Notes {
  from: string | null;
  to: string;
  markdown: string;
  counts: { total: number; withReport: number; withoutReport: number };
}
interface CiRun {
  id: number;
  title: string;
  workflow: string;
  status: string;
  conclusion: string;
  branch: string;
  event: string;
  at: number;
  url: string;
  failed: boolean;
}
type Ci = { available: true; runs: CiRun[] } | { available: false; reason: string };
type Tab = "why" | "branches" | "release" | "ci";
const TABS: Array<{ id: Tab; label: string }> = [
  { id: "why", label: "이 줄은 왜" },
  { id: "branches", label: "브랜치 정리" },
  { id: "release", label: "릴리스 노트" },
  { id: "ci", label: "CI" },
];

/** Markdown, lightly: headings, bullets, the rest as lines. */
function Md({ text }: { text: string }) {
  return (
    <div className="space-y-1 text-[13px] leading-6">
      {text.split("\n").map((l, i) =>
        /^#{1,3} /.test(l) ? (
          <h4 key={i} className="pt-2 text-sm font-medium first:pt-0">
            {l.replace(/^#+ /, "")}
          </h4>
        ) : l.startsWith("- ") ? (
          <p key={i} className="pl-3 -indent-3 text-muted">
            · {l.slice(2)}
          </p>
        ) : l.trim() ? (
          <p key={i} className="text-muted">
            {l}
          </p>
        ) : null,
      )}
    </div>
  );
}

/**
 * 깃: why these lines are the way they are (commit → change report → who agreed), branches to tidy,
 * a release-notes draft between tags, and GitHub Actions results with the failing log's tail.
 */
export function GitView({ runner }: { runner: RunnerApi }) {
  const { settings, status, info } = runner;
  const { folders } = useRepos(runner);
  const [repo, setRepo] = useState("");
  const cwd = repo || folders[0] || "";
  const [tab, setTab] = useState<Tab>("why");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const q = (path: string, extra = "") => `${path}?cwd=${encodeURIComponent(cwd)}${extra}`;

  const [why, setWhy] = useState({ file: "", start: "1", end: "" });
  const [whyOut, setWhyOut] = useState<WhyCommit[] | null>(null);
  const [board, setBoard] = useState<Board | null>(null);
  const [sure, setSure] = useState<string | null>(null);
  const [tags, setTags] = useState<Tag[]>([]);
  const [range, setRange] = useState({ from: "", to: "HEAD" });
  const [notes, setNotes] = useState<Notes | null>(null);
  const [ci, setCi] = useState<Ci | null>(null);
  const [log, setLog] = useState<{ id: number; text: string } | null>(null);

  // The tab's list, read when the tab or folder changes.
  useEffect(() => {
    if (status !== "open" || info?.demo || !cwd) return;
    let stale = false;
    const fail = (e: Error) => !stale && setErr(e.message);
    if (tab === "branches") runnerFetch<{ board: Board }>(settings, `/git/branches?cwd=${encodeURIComponent(cwd)}`).then((r) => !stale && (setBoard(r.board), setErr(null)), fail);
    if (tab === "release") runnerFetch<{ tags: Tag[] }>(settings, `/git/tags?cwd=${encodeURIComponent(cwd)}`).then((r) => !stale && (setTags(r.tags), setErr(null)), fail);
    if (tab === "ci") runnerFetch<{ ci: Ci }>(settings, `/git/ci?cwd=${encodeURIComponent(cwd)}`).then((r) => !stale && (setCi(r.ci), setErr(null)), fail);
    return () => {
      stale = true;
    };
  }, [status, info?.demo, settings, cwd, tab]);

  async function load<T>(key: string, path: string, then: (r: T) => void, init?: RequestInit) {
    setBusy(key);
    setErr(null);
    try {
      then(await runnerFetch<T>(settings, path, init));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  if (info?.demo) return <p className="card px-3 py-6 text-center text-sm text-muted">데모에서는 쓸 수 없습니다.</p>;
  if (status !== "open") return <p className="card px-3 py-6 text-center text-sm text-muted">러너에 연결되면 표시됩니다</p>;
  const tidy = board?.rows.filter((r) => r.advice.length) ?? [];

  return (
    <div className="space-y-3">
      <section className="card space-y-3 px-3 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <RepoPicker id="git-repo" value={cwd} onChange={setRepo} folders={folders} />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {TABS.map((t) => (
            <button key={t.id} className={`btn min-h-8 text-xs ${tab === t.id ? "border-foreground/40 bg-surface-2" : ""}`} onClick={() => setTab(t.id)}>
              {t.label}
            </button>
          ))}
        </div>
        {err && <p className="text-xs text-danger">{err}</p>}
      </section>

      {tab === "why" && (
        <section className="card space-y-3 px-3 py-3">
          <p className="text-xs leading-5 text-muted">파일과 줄 범위를 넣으면 그 줄을 마지막으로 바꾼 커밋과, 커밋에 이어진 변경 보고서(무엇을·왜·누가 동의)를 보여 줍니다. 남의 코드를 고치기 전에.</p>
          <div className="grid gap-2 sm:grid-cols-[1fr_5rem_5rem_auto]">
            <input className="input min-h-9 font-mono text-xs" value={why.file} placeholder="web/components/cart.tsx" onChange={(e) => setWhy((w) => ({ ...w, file: e.target.value }))} />
            <input className="input min-h-9 text-sm" value={why.start} inputMode="numeric" placeholder="시작" onChange={(e) => setWhy((w) => ({ ...w, start: e.target.value.replace(/\D/g, "") }))} />
            <input className="input min-h-9 text-sm" value={why.end} inputMode="numeric" placeholder="끝" onChange={(e) => setWhy((w) => ({ ...w, end: e.target.value.replace(/\D/g, "") }))} />
            <button
              className="btn btn-primary min-h-9"
              disabled={!!busy || !cwd || !why.file.trim() || !why.start}
              onClick={() => void load<{ why: { commits: WhyCommit[] } }>("why", q("/git/why", `&file=${encodeURIComponent(why.file.trim())}&start=${why.start}&end=${why.end || why.start}`), (r) => setWhyOut(r.why.commits))}
            >
              {busy === "why" ? "찾는 중…" : "찾기"}
            </button>
          </div>
          {whyOut && !whyOut.length && <p className="text-xs text-muted">이 범위를 만든 커밋이 없습니다.</p>}
          <ul className="space-y-2">
            {whyOut?.map((c) => (
              <li key={c.sha} className="space-y-1 rounded border border-border px-3 py-2 text-[13px]">
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="font-mono text-[11px] text-muted">{c.committed ? c.sha.slice(0, 7) : "-------"}</span>
                  <span className="font-medium">{c.subject}</span>
                  <span className="ml-auto text-[11px] text-muted">
                    {c.author} · {when(c.at)} · {c.lines}줄
                  </span>
                </div>
                {c.body && <p className="whitespace-pre-wrap text-xs text-muted">{c.body}</p>}
                {c.report ? (
                  <div className="border-l-2 border-border pl-2 text-xs leading-5">
                    <p>
                      변경 보고서 <span className="font-medium">{c.report.title}</span> <span className="text-muted">({c.report.status})</span>
                    </p>
                    {c.report.file && (
                      <p className="text-muted">
                        이 파일: {c.report.file.what} 왜: {c.report.file.why}
                      </p>
                    )}
                    {c.report.reviewers.length > 0 && <p className="text-muted">동의: {c.report.reviewers.join(", ")}</p>}
                  </div>
                ) : (
                  c.committed && <p className="text-[11px] text-muted">이어진 변경 보고서 없음{c.reviewers.length ? ` · 검토 ${c.reviewers.join(", ")}` : ""}</p>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {tab === "branches" && (
        <section className="card">
          <header className="flex flex-wrap items-baseline gap-2 border-b border-border px-3 py-2.5">
            <h3 className="text-sm font-medium">브랜치 정리</h3>
            <span className="text-xs text-muted">
              {board ? `기준 ${board.base ?? "없음"} · 지금 ${board.current ?? "-"} · 살펴볼 것 ${tidy.length}개` : "읽는 중…"}
            </span>
            <button className="btn ml-auto min-h-8 text-xs" disabled={!!busy} onClick={() => void load<{ board: Board }>("board", q("/git/branches"), (r) => setBoard(r.board))}>
              새로 고침
            </button>
          </header>
          {board && !tidy.length && <p className="px-3 py-3 text-xs text-muted">정리할 브랜치가 없습니다.</p>}
          <ul className="divide-y divide-border/70">
            {tidy.map((r) => (
              <li key={`${r.kind}:${r.name}`} className="space-y-1 px-3 py-2 text-[13px]">
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="font-mono">{r.name}</span>
                  {r.kind === "remote" && <span className="text-[11px] text-muted">원격</span>}
                  {r.current && <span className="text-[11px] text-muted">지금 브랜치</span>}
                  <span className="text-xs text-muted">{r.advice.join(" · ")}</span>
                  <span className="ml-auto text-[11px] text-muted">{when(r.lastAt)}</span>
                </div>
                <p className="truncate text-xs text-muted">{r.lastSubject}</p>
                {r.canDelete &&
                  (sure === r.name ? (
                    <p className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="text-warn">{r.name}을(를) 지웁니다. 기준 브랜치에 모두 합쳐져 있어 커밋은 사라지지 않습니다.</span>
                      <button
                        className="btn min-h-8 text-xs"
                        disabled={!!busy}
                        onClick={() =>
                          void load<{ board: Board }>("del", "/git/branches/delete", (x) => (setBoard(x.board), setSure(null), setNote(`${r.name}을(를) 지웠습니다`)), { method: "POST", body: JSON.stringify({ root: cwd, name: r.name }) })
                        }
                      >
                        지우기
                      </button>
                      <button className="btn min-h-8 text-xs" onClick={() => setSure(null)}>
                        그만두기
                      </button>
                    </p>
                  ) : (
                    <button className="text-xs text-accent underline" onClick={() => setSure(r.name)}>
                      이 브랜치 지우기
                    </button>
                  ))}
              </li>
            ))}
          </ul>
        </section>
      )}

      {tab === "release" && (
        <section className="card space-y-3 px-3 py-3">
          <p className="text-xs leading-5 text-muted">두 지점 사이의 커밋을 종류별로 묶고, 커밋마다 이어진 변경 보고서 제목을 붙입니다. 보고서 없이 들어간 커밋은 따로 모읍니다. 시작을 비우면 바로 앞 태그부터.</p>
          <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <select className="input min-h-9 text-sm" value={range.from} onChange={(e) => setRange((x) => ({ ...x, from: e.target.value }))}>
              <option value="">시작: 앞 태그(자동)</option>
              {tags.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name} · {when(t.at)}
                </option>
              ))}
            </select>
            <input className="input min-h-9 font-mono text-xs" value={range.to} placeholder="HEAD 또는 태그" onChange={(e) => setRange((x) => ({ ...x, to: e.target.value }))} />
            <button
              className="btn btn-primary min-h-9"
              disabled={!!busy || !cwd}
              onClick={() => void load<{ notes: Notes }>("notes", q("/git/release", `&from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to || "HEAD")}`), (r) => setNotes(r.notes))}
            >
              {busy === "notes" ? "쓰는 중…" : "초안 만들기"}
            </button>
          </div>
          {notes && (
            <div className="space-y-2 rounded border border-border px-3 py-2">
              <div className="flex flex-wrap items-baseline gap-2 text-xs text-muted">
                <span>
                  {notes.from ?? "처음"} → {notes.to} · 커밋 {notes.counts.total}개 · 보고서 있음 {notes.counts.withReport} · 없음 {notes.counts.withoutReport}
                </span>
                <button
                  className="btn ml-auto min-h-8 text-xs"
                  onClick={() =>
                    void navigator.clipboard.writeText(notes.markdown).then(
                      () => setNote("릴리스 노트를 복사했습니다"),
                      () => setNote("복사하지 못했습니다"),
                    )
                  }
                >
                  마크다운 복사
                </button>
              </div>
              <Md text={notes.markdown} />
            </div>
          )}
        </section>
      )}

      {tab === "ci" && (
        <section className="card">
          <header className="flex flex-wrap items-baseline gap-2 border-b border-border px-3 py-2.5">
            <h3 className="text-sm font-medium">GitHub Actions</h3>
            <span className="text-xs text-muted">gh로 읽습니다. 실패한 실행을 누르면 실패 단계 로그 끝(비밀값 가림).</span>
            <button className="btn ml-auto min-h-8 text-xs" disabled={!!busy} onClick={() => void load<{ ci: Ci }>("ci", q("/git/ci"), (r) => setCi(r.ci))}>
              새로 고침
            </button>
          </header>
          {ci && !ci.available && <p className="px-3 py-3 text-xs text-warn">{ci.reason}</p>}
          {ci?.available && !ci.runs.length && <p className="px-3 py-3 text-xs text-muted">실행 기록이 없습니다.</p>}
          <ul className="divide-y divide-border/70">
            {ci?.available &&
              ci.runs.map((r) => (
                <li key={r.id} className="space-y-1 px-3 py-2 text-[13px]">
                  <div className="flex flex-wrap items-baseline gap-2">
                    <span className={r.failed ? "text-danger" : r.conclusion === "success" ? "text-ok" : "text-muted"}>{r.failed ? "실패" : r.conclusion === "success" ? "통과" : r.conclusion || r.status}</span>
                    <span className="font-medium">{r.workflow}</span>
                    <span className="truncate text-xs text-muted">
                      {r.branch} · {r.title}
                    </span>
                    <span className="ml-auto text-[11px] text-muted">{when(r.at)}</span>
                  </div>
                  {r.failed && (
                    <button
                      className="text-xs text-accent underline"
                      disabled={!!busy}
                      onClick={() =>
                        void load<{ failure: { available: true; id: number; log: string } | { available: false; reason: string } }>("log", q(`/git/ci/${r.id}`), (x) =>
                          setLog({ id: r.id, text: x.failure.available ? x.failure.log : x.failure.reason }),
                        )
                      }
                    >
                      {busy === "log" ? "읽는 중…" : "실패 로그 보기"}
                    </button>
                  )}
                  {log?.id === r.id && <pre className="max-h-80 overflow-auto rounded bg-surface-2 px-2 py-1.5 font-mono text-[11px] leading-4">{log.text}</pre>}
                </li>
              ))}
          </ul>
        </section>
      )}
      {note && <p className="text-xs text-muted">{note}</p>}
    </div>
  );
}
