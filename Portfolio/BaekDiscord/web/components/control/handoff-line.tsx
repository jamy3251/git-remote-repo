"use client";

import { useEffect, useState } from "react";
import type { HandoffProject } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { projectName, type HandoffResponse } from "@/lib/runner/handoff";

type Load = { cwd: string; project: HandoffProject | null } | { cwd: string; error: string };

/**
 * In the new-task form: whether the chosen folder's project keeps handoff records. If it does, the
 * session reads the earlier ones and leaves its own (a checkbox turns that off for one run). If not,
 * one button starts it.
 */
export function HandoffLine({ runner, cwd, enabled, onEnabled }: { runner: RunnerApi; cwd: string; enabled: boolean; onEnabled: (v: boolean) => void }) {
  const { settings, status, info } = runner;
  const [load, setLoad] = useState<Load | null>(null);
  const [busy, setBusy] = useState(false);
  const folder = cwd.trim();
  const usable = status === "open" && info?.demo !== true && folder.length > 0;

  useEffect(() => {
    if (!usable) return;
    let stale = false;
    // Typing a path fires on every key: wait until it settles.
    const t = setTimeout(() => {
      runnerFetch<HandoffResponse>(settings, `/handoffs?cwd=${encodeURIComponent(folder)}`)
        .then((r) => !stale && setLoad({ cwd: folder, project: r.projects[0] ?? null }))
        .catch((e: Error) => !stale && setLoad({ cwd: folder, error: e.message }));
    }, 300);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [usable, settings, folder]);

  if (!usable || !load || load.cwd !== folder) return null;
  // A folder that does not exist yet is reported by the folder picker and by "시작".
  if ("error" in load) return null;

  async function start() {
    setBusy(true);
    try {
      const r = await runnerFetch<HandoffResponse>(settings, "/handoffs/init", { method: "POST", body: JSON.stringify({ cwd: folder }) });
      setLoad({ cwd: folder, project: r.projects[0] ?? null });
    } catch (e) {
      setLoad({ cwd: folder, error: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  if (!load.project) {
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
        <span className="min-w-0 flex-1 text-xs text-muted">
          이 폴더는 인계 기록을 쓰지 않습니다. 시작하면 세션이 끝날 때마다 한 일, 결정과 이유, 남은 일이 <span className="font-mono">.devhub/handoffs</span>에 쌓이고 다음 세션이 먼저 읽습니다.
        </span>
        <button type="button" className="btn min-h-9 shrink-0 px-3 text-xs" onClick={() => void start()} disabled={busy}>
          {busy ? "만드는 중…" : "인계 기록 시작"}
        </button>
      </div>
    );
  }

  const n = load.project.entries.length;
  return (
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" className="mt-0.5 h-4 w-4 accent-accent" checked={enabled} onChange={(e) => onEnabled(e.target.checked)} />
      <span>
        인계 기록 읽고 남기기
        <span className="block text-xs text-muted">
          {projectName(load.project.root)} · {n > 0 ? `앞선 기록 ${n}건 중 이 폴더와 관련된 최근 것을 지시 앞에 붙이고` : "아직 기록이 없어 이번이 첫 기록이고"}, 끝나면 이 세션의 기록을 남깁니다. 대화형 Claude는 시작할 때 기록을 받고 기록 파일을 직접 씁니다.
        </span>
      </span>
    </label>
  );
}
