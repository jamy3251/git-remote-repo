"use client";

import { useEffect, useState } from "react";
import type { Handoff, HandoffProject } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { HANDOFF_SECTIONS, authorsOf, continuePrompt, openWork, preview, projectName, projectSummary, recordFolder, takeoverPrompt, type HandoffResponse } from "@/lib/runner/handoff";
import type { DraftRequest } from "./worklog-view";

type Load = { state: "loading" } | { state: "ready"; projects: HandoffProject[]; conversations?: { sessions: number; wrote: number } } | { state: "error"; message: string };

const dateText = (ts: number) => new Date(ts).toLocaleDateString("ko-KR", { month: "numeric", day: "numeric" });

/**
 * Records that finished sessions left in each project (`.devhub/handoffs`): what was done, what was
 * decided and why, what failed, what is left. They are files in the project, so a teammate's records
 * appear here after a pull.
 */
export function HandoffView({ runner, onDraft, className = "" }: { runner: RunnerApi; onDraft?: (d: DraftRequest) => void; className?: string }) {
  const { settings, status, info, worklog } = runner;
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const open = status === "open";
  const demo = info?.demo === true;
  // A session that just ended may have written a record: read again when the work log grows.
  const finished = worklog.length;
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!open || demo) return;
    let stale = false;
    runnerFetch<HandoffResponse>(settings, "/handoffs")
      .then((r) => !stale && setLoad({ state: "ready", projects: r.projects, conversations: r.conversations }))
      .catch((e: Error) => !stale && setLoad({ state: "error", message: e.message }));
    return () => {
      stale = true;
    };
  }, [open, demo, settings, finished, reload]);

  // The demo runner has no HTTP API.
  if (demo) return null;

  const projects = open && load.state === "ready" ? load.projects : null;

  return (
    <section className={`card ${className}`}>
      <header className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 border-b border-border px-3 py-2.5">
        <h2 className="text-sm font-medium">인계 기록</h2>
        <span className="text-xs text-muted">세션이 끝날 때 프로젝트에 남기는 기록. 다음 세션이 먼저 읽습니다.</span>
        {open && load.state === "ready" && load.conversations && load.conversations.sessions > 0 && (
          <span className="ml-auto text-[11px] text-muted" title="파일을 바꾼 대화형 세션 중 스스로 기록 파일을 남긴 비율">
            대화창이 직접 남긴 기록 {load.conversations.wrote}/{load.conversations.sessions}
          </span>
        )}
      </header>
      {!open && <p className="px-3 py-6 text-center text-sm text-muted">러너에 연결되면 표시됩니다</p>}
      {open && load.state === "loading" && <p className="px-3 py-6 text-center text-sm text-muted">읽는 중…</p>}
      {open && load.state === "error" && <p className="px-3 py-6 text-center text-sm text-danger">기록을 읽지 못했습니다: {load.message}</p>}
      {projects && projects.length === 0 && (
        <p className="px-3 py-6 text-center text-sm text-muted">아직 인계 기록을 쓰는 프로젝트가 없습니다. 새 작업에서 폴더를 고른 뒤 &ldquo;인계 기록 시작&rdquo;을 누르세요.</p>
      )}
      {projects?.map((p) => <Project key={p.root} p={p} runner={runner} onDraft={onDraft} onChanged={() => setReload((n) => n + 1)} />)}
    </section>
  );
}

/** One project: its records, and a way to pick up what one person left open when they are away. */
function Project({ p, runner, onDraft, onChanged }: { p: HandoffProject; runner: RunnerApi; onDraft?: (d: DraftRequest) => void; onChanged: () => void }) {
  const [compact, setCompact] = useState<"idle" | "confirm" | "busy">("idle");
  const [note, setNote] = useState<string | null>(null);
  const [now] = useState(() => Date.now());
  const oldCount = p.entries.filter((h) => !h.id.startsWith("archive-") && now - h.at > 60 * 24 * 60 * 60_000).length;
  async function runCompact() {
    setCompact("busy");
    try {
      const r = await runnerFetch<{ folded: number }>(runner.settings, "/handoffs/compact", { method: "POST", body: JSON.stringify({ cwd: p.root }) });
      setNote(r.folded ? `기록 ${r.folded}건을 하나로 묶었습니다. 바뀐 파일을 커밋하세요.` : "묶을 만큼 오래된 기록이 없습니다.");
      onChanged();
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setCompact("idle");
    }
  }
  const [who, setWho] = useState("all");
  const people = authorsOf(p.entries);
  const person = people.find((a) => a.author === who);
  const work = person ? openWork(p.entries, person.author) : [];
  const shown = person ? p.entries.filter((h) => h.author === person.author) : p.entries;
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 bg-surface/95 px-3 pb-1 pt-3 text-[11px] text-muted">
        <span className="font-medium text-foreground" title={p.root}>
          {projectName(p.root)}
        </span>
        <span>{projectSummary(p)}</span>
        {oldCount >= 2 &&
          (compact === "confirm" ? (
            <button className="btn min-h-9 text-xs" onClick={() => void runCompact()}>
              60일 지난 {oldCount}건을 하나로 묶기
            </button>
          ) : (
            <button className="btn min-h-9 text-xs" disabled={compact === "busy"} onClick={() => setCompact("confirm")} title="60일 지난 기록을 결정, 주의, 남은 일을 살린 묶음 하나로 줄입니다">
              {compact === "busy" ? "정리하는 중…" : "오래된 기록 정리"}
            </button>
          ))}
        {note && <span className="w-full text-muted">{note}</span>}
        {people.length > 1 && (
          <select className="input ml-auto min-h-9 w-auto max-w-[55%] text-xs" value={person ? who : "all"} onChange={(e) => setWho(e.target.value)} aria-label="사람별로 보기">
            <option value="all">모든 사람</option>
            {people.map((a) => (
              <option key={a.author} value={a.author}>
                {a.author}
                {a.open > 0 ? ` · 남은 일 ${a.open}` : ""}
              </option>
            ))}
          </select>
        )}
      </div>
      {person && (
        <div className="mx-3 my-2 rounded-md border border-border px-3 py-2 text-xs">
          <div className="font-medium text-foreground">
            {person.author}이(가) 남긴 일 {work.length}개
          </div>
          {work.length === 0 ? (
            <p className="mt-1 text-muted">남긴 일이 없습니다.</p>
          ) : (
            <>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 leading-relaxed">
                {work.map((w) => (
                  <li key={w.item} className="break-words">
                    {w.item} <span className="text-muted">· {w.from.title}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-muted">자리를 비웠을 때 다른 사람이 이어받을 수 있습니다. 이미 끝난 항목이 섞여 있을 수 있어, 지시가 항목마다 먼저 확인하게 합니다.</p>
              {onDraft && (
                <button className="btn mt-2 min-h-9 text-xs" onClick={() => onDraft({ cwd: p.root, prompt: takeoverPrompt(person.author, p.entries) })}>
                  이 사람 일 이어받기
                </button>
              )}
            </>
          )}
        </div>
      )}
      {shown.length === 0 ? (
        <p className="px-3 pb-3 text-xs text-muted">이 프로젝트에서 세션이 끝나면 여기에 쌓입니다.</p>
      ) : (
        <ul className="divide-y divide-border/70">
          {shown.slice(0, 30).map((h) => (
            <Row key={h.id} root={p.root} h={h} onDraft={onDraft} />
          ))}
        </ul>
      )}
    </div>
  );
}

function Row({ root, h, onDraft }: { root: string; h: Handoff; onDraft?: (d: DraftRequest) => void }) {
  const [open, setOpen] = useState(false);
  const line = preview(h);
  return (
    <li>
      <button className="flex w-full flex-col gap-0.5 px-3 py-2.5 text-left" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span className="flex w-full items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-sm">{h.title}</span>
          {h.next.length > 0 && <span className="shrink-0 text-[11px] text-warn">남은 일 {h.next.length}</span>}
          <span className="shrink-0 text-[11px] text-muted">
            {h.author}
            {h.to?.length ? ` → ${h.to.join(", ")}` : ""} · {dateText(h.at)}
          </span>
        </span>
        {!open && line && <span className="line-clamp-2 text-xs text-muted">{line}</span>}
      </button>
      {open && (
        <div className="space-y-2 px-3 pb-3 text-xs">
          <p className="text-muted">
            {h.folder || "프로젝트 폴더"}
            {h.branch ? ` · ${h.branch}` : ""}
            {h.agent ? ` · ${h.agent}` : ""}
            {h.source === "auto" ? " · AI가 남기지 않아 러너가 본 것만 기록" : ""}
          </p>
          {HANDOFF_SECTIONS.filter((s) => h[s.key].length > 0).map((s) => (
            <div key={s.key}>
              <div className="font-medium text-foreground">{s.label}</div>
              <ul className="mt-0.5 list-disc space-y-0.5 pl-4 leading-relaxed">
                {h[s.key].map((item) => (
                  <li key={item} className="break-words">
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {h.files.length > 0 && (
            <p className="break-all font-mono text-[11px] text-muted">
              {h.files.slice(0, 8).join(", ")}
              {h.files.length > 8 ? ` 외 ${h.files.length - 8}개` : ""}
            </p>
          )}
          {onDraft && h.next.length > 0 && (
            <button className="btn min-h-9 text-xs" onClick={() => onDraft({ cwd: recordFolder(root, h), prompt: continuePrompt(h), preset: h.agent })}>
              남은 일 이어서 하기
            </button>
          )}
        </div>
      )}
    </li>
  );
}
