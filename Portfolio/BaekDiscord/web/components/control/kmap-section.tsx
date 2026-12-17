"use client";

import { useState } from "react";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { KmapView } from "./kmap-view";
import { RepoPicker, useRepos } from "./repo-picker";

/** 지식 지도: pick a project, then the map of its documents, decisions, people and code folders. */
export function KmapSection({ runner }: { runner: RunnerApi }) {
  const { folders } = useRepos(runner);
  const [repo, setRepo] = useState("");
  const cwd = repo || folders[0] || "";
  if (runner.info?.demo) return <p className="card px-3 py-6 text-center text-sm text-muted">데모에서는 지식 지도를 쓸 수 없습니다.</p>;
  if (runner.status !== "open") return <p className="card px-3 py-6 text-center text-sm text-muted">러너에 연결되면 표시됩니다</p>;
  return (
    <div className="space-y-3">
      <section className="card px-3 py-3">
        <RepoPicker id="kmap-repo" value={cwd} onChange={setRepo} folders={folders} />
        {!cwd && <p className="mt-2 text-xs text-muted">프로젝트 폴더를 고르세요.</p>}
      </section>
      {cwd && <KmapView runner={runner} cwd={cwd} />}
    </div>
  );
}
