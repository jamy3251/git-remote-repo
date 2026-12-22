"use client";

import { useEffect, useState } from "react";
import type { WebCheck, WebCodeOpen, WebProposal, WebSeen } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { RepoPicker, useRepos, when } from "./repo-picker";
import { WebAiRelay } from "./webai-relay";

interface State {
  open: WebCodeOpen[];
  proposals: WebProposal[];
  seen: WebSeen[];
}
const base = (p: string) => p.split(/[\\/]/).filter(Boolean).at(-1) ?? p;

/** Code opened to web AIs, the changes they propose, and what they did (runner/src/webcode.ts). */
export function useWebCode(runner: RunnerApi) {
  const { settings, status, info, rev } = runner;
  const [state, setState] = useState<State>({ open: [], proposals: [], seen: [] });
  useEffect(() => {
    if (status !== "open" || info?.demo) return;
    let stale = false;
    runnerFetch<State>(settings, "/webcode")
      .then((r) => !stale && setState(r))
      .catch(() => undefined);
    return () => {
      stale = true;
    };
  }, [settings, status, info?.demo, rev.webcode]);
  const act = (route: "open" | "apply" | "decline" | "check", body: unknown) => runnerFetch(settings, `/webcode/${route}`, { method: "POST", body: JSON.stringify(body) });
  return { ...state, act };
}

const KIND = { new: "새 파일", change: "고침", remove: "지움" } as const;

function Diff({ text }: { text: string }) {
  return (
    <pre className="max-h-96 overflow-auto rounded border border-border bg-surface py-1 font-mono text-[11px] leading-[1.5]">
      {text.split("\n").map((l, i) => (
        <div key={i} className={`w-max min-w-full whitespace-pre px-2 ${l.startsWith("+") ? "bg-ok/10 text-ok" : l.startsWith("-") ? "bg-danger/10 text-danger" : l.startsWith("@@") ? "text-muted" : ""}`}>
          {l || " "}
        </div>
      ))}
    </pre>
  );
}

const CHECK = { running: { text: "시험 돌리는 중", cls: "text-muted" }, passed: { text: "시험 통과", cls: "text-ok" }, failed: { text: "시험 실패", cls: "text-danger" }, timeout: { text: "시험 시간 초과", cls: "text-danger" }, skipped: { text: "시험 안 돌림", cls: "text-muted" } } as const;

const PART = { waiting: { text: "기다림", cls: "text-muted" }, running: { text: "돌리는 중", cls: "text-muted" }, passed: { text: "통과", cls: "text-ok" }, failed: { text: "실패", cls: "text-danger" }, timeout: { text: "시간 초과", cls: "text-danger" } } as const;

/** The project's check after the change went in: the web AI reads the same result. */
function CheckLine({ c, onRun, busy }: { c: WebCheck; onRun: () => void; busy: boolean }) {
  // A failure opens its output; once the person toggles, their choice stays.
  const [picked, setShow] = useState<boolean | null>(null);
  const show = picked ?? c.state === "failed";
  return (
    <div className="border-t border-border px-3.5 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className={CHECK[c.state].cls}>{CHECK[c.state].text}</span>
        {c.command && !c.parts?.length && <code className="min-w-0 break-all font-mono text-muted">{c.command}</code>}
        {c.endedAt && c.state !== "skipped" && <span className="text-muted">{Math.max(1, Math.round((c.endedAt - c.startedAt) / 1000))}초</span>}
        {c.tail && (
          <button className="min-h-8 text-accent" aria-expanded={show} onClick={() => setShow(!show)}>
            {show ? "출력 접기" : "출력 보기"}
          </button>
        )}
        {c.state !== "running" && c.command && (
          <button className="ml-auto min-h-8 text-accent" disabled={busy} onClick={onRun}>
            {c.state === "skipped" ? "직접 돌리기" : "다시 돌리기"}
          </button>
        )}
      </div>
      {c.parts && c.parts.length > 0 && (
        <ul className="mt-1 space-y-0.5">
          {c.parts.map((x) => (
            <li key={x.dir} className="flex flex-wrap items-baseline gap-2">
              <span className={PART[x.state].cls}>{PART[x.state].text}</span>
              <span className="font-mono">{x.dir || "(루트)"}</span>
              <code className="min-w-0 break-all font-mono text-muted">{x.command}</code>
            </li>
          ))}
        </ul>
      )}
      {c.note && <p className="mt-0.5 text-muted">{c.note}</p>}
      {show && c.tail && <pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded border border-border bg-surface p-2 font-mono text-[11px]">{c.tail}</pre>}
      <p className="mt-0.5 text-muted">웹 AI도 이 결과를 읽습니다.</p>
    </div>
  );
}

/** One proposed change: every file's diff, then apply it or send it back with a reason. */
export function ProposalCard({ p, act, onReport }: { p: WebProposal; act: ReturnType<typeof useWebCode>["act"]; onReport?: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const [back, setBack] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function go(route: "apply" | "decline" | "check") {
    setBusy(true);
    setErr(null);
    try {
      await act(route, { id: p.id, note });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={`w-full max-w-[92%] overflow-hidden rounded-2xl rounded-bl-md border bg-surface-2 ${p.state === "waiting" ? "border-accent/50" : "border-border"}`}>
      <div className="px-3.5 pb-1 pt-2.5">
        <div className="text-[11px] text-muted">
          {p.who}의 고침 · {base(p.root)} · {when(p.at)}
        </div>
        <p className="break-words text-[15px] font-medium leading-snug">{p.title}</p>
        {p.why && <p className="mt-1 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-muted">{p.why}</p>}
      </div>
      <ul className="px-3.5 pb-1">
        {p.files.map((f) => (
          <li key={f.path}>
            <button className="flex min-h-9 w-full items-center gap-2 text-left text-xs" aria-expanded={open === f.path} onClick={() => setOpen(open === f.path ? null : f.path)}>
              <span className={`w-11 shrink-0 ${f.kind === "remove" ? "text-danger" : "text-muted"}`}>{KIND[f.kind]}</span>
              <span className="min-w-0 flex-1 break-all font-mono">{f.path}</span>
              <span className="shrink-0 text-muted">
                +{f.added} −{f.removed}
              </span>
              <span className="shrink-0 text-accent">{open === f.path ? "접기" : "보기"}</span>
            </button>
            {open === f.path && <Diff text={f.diff || "(내용 없음)"} />}
          </li>
        ))}
      </ul>
      {err && <p className="px-3.5 pb-1 text-xs text-danger">{err}</p>}
      {p.state === "waiting" ? (
        <div className="space-y-2 border-t border-border px-3.5 py-2.5">
          {back && (
            <textarea className="input min-h-16 text-sm" aria-label="돌려보내는 이유" autoFocus value={note} maxLength={2000} placeholder="무엇을 다르게 해야 하나요? 웹 AI가 이 글을 읽고 다시 냅니다" onChange={(e) => setNote(e.target.value)} />
          )}
          <div className="flex flex-wrap gap-2">
            {back ? (
              <>
                <button className="btn btn-primary min-h-10" disabled={busy} onClick={() => void go("decline")}>
                  이유와 함께 돌려보내기
                </button>
                <button className="btn min-h-10" disabled={busy} onClick={() => setBack(false)}>
                  취소
                </button>
              </>
            ) : (
              <>
                <button className="btn btn-primary min-h-10" disabled={busy} onClick={() => void go("apply")}>
                  {busy ? "적용하는 중" : "적용"}
                </button>
                <button className="btn min-h-10" disabled={busy} onClick={() => setBack(true)}>
                  돌려보내기
                </button>
              </>
            )}
          </div>
        </div>
      ) : (
        <p className="border-t border-border px-3.5 py-2 text-xs text-muted">
          {p.state === "applied" ? <span className="text-ok">적용함</span> : "돌려보냄"}
          {p.by ? ` · ${p.by}` : ""}
          {p.note ? ` · ${p.note}` : ""}
          {p.report && onReport && (
            <button className="ml-2 min-h-8 text-accent" onClick={onReport}>
              변경 보고서
            </button>
          )}
        </p>
      )}
      {p.state === "applied" && p.check && <CheckLine c={p.check} busy={busy} onRun={() => void go("check")} />}
    </div>
  );
}

/** 웹 AI와 같이 일하기: open a project's code over the connector; without one, the paste round trip below. */
export function WebWork({ runner, onReports, onConnect }: { runner: RunnerApi; onReports: () => void; onConnect: () => void }) {
  const web = useWebCode(runner);
  const { folders } = useRepos(runner);
  const cwdRoot = (runner.info?.cwdRoot ?? "").replace(/[\\/]+$/, "").toLowerCase();
  // Only folders the runner may open, and not the one that holds every project.
  const closed = folders.filter((f) => !!cwdRoot && f.toLowerCase().startsWith(cwdRoot) && f.replace(/[\\/]+$/, "").toLowerCase() !== cwdRoot && !web.open.some((o) => o.root.toLowerCase() === f.toLowerCase()));
  const [repo, setRepo] = useState("");
  const root = repo || closed[0] || "";
  const [edit, setEdit] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const waiting = web.proposals.filter((p) => p.state === "waiting");
  const last = web.seen[0];

  async function open(r: string, on: boolean, canEdit: boolean) {
    setErr(null);
    try {
      await web.act("open", { root: r, open: on, edit: canEdit });
      setRepo("");
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  return (
    <div className="space-y-4 text-sm">
      <section className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-0 flex-1">
            {last ? (
              <>
                <span className="font-medium">{last.who}</span> <span className="text-muted">{when(last.at)}</span> {last.what}
              </>
            ) : (
              <span className="text-muted">아직 커넥터로 들어온 웹 AI가 없습니다.</span>
            )}
          </p>
          <button className="btn min-h-10" onClick={onConnect}>
            {last ? "연결 주소" : "웹 AI 연결하기"}
          </button>
        </div>

        {waiting.map((p) => (
          <ProposalCard key={p.id} p={p} act={web.act} onReport={onReports} />
        ))}

        {web.open.length > 0 && (
          <ul className="divide-y divide-border rounded border border-border">
            {web.open.map((o) => (
              <li key={o.root} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{base(o.root)}</span>
                  <span className="block truncate font-mono text-[11px] text-muted">{o.root}</span>
                </span>
                <label className="flex min-h-9 items-center gap-1.5 text-xs">
                  <input type="checkbox" className="h-4 w-4 accent-accent" checked={o.edit} onChange={(e) => void open(o.root, true, e.target.checked)} />
                  고침 제안도 받기
                </label>
                <button className="btn min-h-9 text-xs" onClick={() => void open(o.root, false, false)}>
                  닫기
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="space-y-2">
          <p className="text-xs leading-5 text-muted">
            프로젝트를 열면 연결된 claude.ai·ChatGPT가 그 코드를 읽고 고침을 냅니다. 읽은 코드는 그 서비스로 전송됩니다. 파일은 적용을 눌러야 바뀌고, git이 무시하는 파일과 키 파일은 열리지 않습니다.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex w-full">
              <RepoPicker id="webcode-repo" value={root} onChange={setRepo} folders={closed} />
            </div>
            <label className="flex min-h-10 items-center gap-1.5 text-xs">
              <input type="checkbox" className="h-4 w-4 accent-accent" checked={edit} onChange={(e) => setEdit(e.target.checked)} />
              고침 제안도 받기
            </label>
            <button className="btn btn-primary min-h-10" disabled={!root.trim()} onClick={() => void open(root, true, edit)}>
              이 프로젝트 열기
            </button>
          </div>
          {err && <p className="text-xs text-danger">{err}</p>}
        </div>

        {web.seen.length > 1 && (
          <details className="text-xs text-muted">
            <summary className="cursor-pointer">웹 AI가 한 일</summary>
            <ul className="mt-1.5 space-y-1">
              {web.seen.map((s, i) => (
                <li key={i}>
                  {when(s.at)} <span className="text-foreground">{s.who}</span> {s.what}
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>

      <details className="border-t border-border pt-3">
        <summary className="min-h-8 cursor-pointer text-sm font-medium">커넥터를 못 쓰는 채팅이면 붙여 넣기로</summary>
        <div className="mt-2">
          <WebAiRelay runner={runner} onReports={onReports} />
        </div>
      </details>
    </div>
  );
}
