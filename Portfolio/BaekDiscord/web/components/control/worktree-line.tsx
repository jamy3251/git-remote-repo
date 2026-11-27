"use client";

import { useState } from "react";
import type { WorkLogEntry, WorktreeInfo } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";

const stateText: Record<WorktreeInfo["state"], string> = { kept: "따로 보관 중", applied: "원래 폴더에 적용함", discarded: "버림" };

/**
 * A finished session that worked in its own worktree: its changes wait on a branch until they are
 * applied to the original folder or thrown away.
 */
export function WorktreeLine({ entry, runner }: { entry: WorkLogEntry; runner: RunnerApi }) {
  const wt = entry.worktree!;
  const [busy, setBusy] = useState<"apply" | "discard" | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function act(action: "apply" | "discard") {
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
        <span className="font-mono text-[11px] text-muted">{wt.branch}</span>
      </div>
      {wt.state === "kept" && (
        <>
          <p className="mt-1 text-muted">이 세션의 변경은 아직 원래 폴더에 없습니다. 적용하면 원래 폴더의 파일이 바뀌고(커밋은 하지 않음), 버리면 브랜치와 작업 공간이 지워집니다.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button className="btn btn-primary min-h-9 text-xs" disabled={busy !== null} onClick={() => void act("apply")}>
              {busy === "apply" ? "적용하는 중…" : "원래 폴더에 적용"}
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
