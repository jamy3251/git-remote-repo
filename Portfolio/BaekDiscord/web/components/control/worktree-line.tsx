"use client";

import { useState } from "react";
import type { WorkLogEntry, WorktreeInfo } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";

const stateText: Record<WorktreeInfo["state"], string> = { kept: "따로 보관 중", applied: "원래 폴더에 적용함", discarded: "버림", branched: "브랜치로 남김" };

type Action = "apply" | "merge" | "branch" | "discard" | "pr";

/**
 * A finished session that worked in its own worktree: its changes wait on a branch until they are
 * applied to the original folder, kept as a commit on the branch, or thrown away.
 */
export function WorktreeLine({ entry, runner }: { entry: WorkLogEntry; runner: RunnerApi }) {
  const wt = entry.worktree!;
  const [busy, setBusy] = useState<Action | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function act(action: Action) {
    setBusy(action);
    setErr(null);
    try {
      // The runner broadcasts the updated entry; the work log picks it up from there.
      await runnerFetch<{ entry: WorkLogEntry }>(runner.settings, `/worktrees/${entry.id}/${action}`, { method: "POST" });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
      setConfirmDiscard(false);
    }
  }

  return (
    <div className="rounded-md border border-border px-2.5 py-2 text-xs">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="font-medium text-foreground">격리된 작업 공간</span>
        <span className={wt.state === "kept" ? "text-warn" : "text-muted"}>{stateText[wt.state]}</span>
        <span className="font-mono text-[11px] text-muted">
          {wt.branch}
          {wt.commit ? ` @ ${wt.commit.slice(0, 7)}` : ""}
        </span>
      </div>
      {wt.note && <p className="mt-1 text-muted">{wt.note}</p>}
      {!!wt.conflicts?.length && (
        <ul className="mt-1 list-disc pl-4 text-warn">
          {wt.conflicts.slice(0, 20).map((c) => (
            <li key={c} className="break-all font-mono text-[11px]">
              {c}
            </li>
          ))}
        </ul>
      )}
      {wt.state === "branched" && (
        <>
          {wt.prUrl ? (
            <p className="mt-1 text-muted">
              PR:{" "}
              <a className="break-all text-accent underline" href={wt.prUrl} target="_blank" rel="noreferrer">
                {wt.prUrl}
              </a>
            </p>
          ) : (
            <>
              <p className="mt-1 text-muted">
                변경은 브랜치 <span className="font-mono">{wt.branch}</span>에 커밋되어 있습니다{wt.pushed ? "(origin에 푸시함)" : ""}. 평소처럼 병합하거나, 푸시해서 PR을 만드세요.
              </p>
              <div className="mt-2">
                <button className="btn min-h-9 text-xs" disabled={busy !== null} onClick={() => void act("pr")}>
                  {busy === "pr" ? "푸시하는 중…" : wt.pushed ? "PR 다시 만들기" : "푸시하고 PR 만들기"}
                </button>
              </div>
            </>
          )}
        </>
      )}
      {wt.state === "kept" && (
        <>
          <p className="mt-1 text-muted">
            이 세션의 변경은 아직 원래 폴더에 없습니다. 적용하면 원래 폴더의 파일이 바뀌고(커밋은 하지 않음), 브랜치로 남기면 브랜치에 커밋만 하고, 버리면 브랜치와 작업 공간이 지워집니다.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button className="btn btn-primary min-h-9 text-xs" disabled={busy !== null} onClick={() => void act("apply")}>
              {busy === "apply" ? "적용하는 중…" : "원래 폴더에 적용"}
            </button>
            {!!wt.conflicts?.length && (
              <button className="btn min-h-9 text-xs" disabled={busy !== null} onClick={() => void act("merge")} title="충돌한 파일에 <<<<<<< 표시를 넣어 적용하고, 원래 작업은 브랜치에 남깁니다">
                {busy === "merge" ? "적용하는 중…" : "충돌 표시하고 적용"}
              </button>
            )}
            <button className="btn min-h-9 text-xs" disabled={busy !== null} onClick={() => void act("branch")}>
              {busy === "branch" ? "커밋하는 중…" : "브랜치로 남기기"}
            </button>
            {confirmDiscard ? (
              <button className="btn min-h-9 border-danger/50 text-xs text-danger" disabled={busy !== null} onClick={() => void act("discard")}>
                {busy === "discard" ? "버리는 중…" : "정말 버리기"}
              </button>
            ) : (
              <button className="btn min-h-9 text-xs" disabled={busy !== null} onClick={() => setConfirmDiscard(true)}>
                버리기
              </button>
            )}
          </div>
        </>
      )}
      {(err || wt.error) && <p className="mt-1.5 text-danger">{err ?? wt.error}</p>}
    </div>
  );
}
