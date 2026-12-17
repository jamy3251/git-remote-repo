"use client";

import { useState } from "react";
import { runnerFetch, type RunnerSettings } from "@/lib/runner/settings";

interface Finding {
  file: string;
  line: number;
  kind: "link" | "anchor" | "path" | "script" | "env";
  what: string;
  text: string;
  maybe: string | null;
}
interface Check {
  docs: number;
  skipped: number;
  findings: Finding[];
  total: number;
}
const KIND = { link: "끊긴 링크", anchor: "없는 제목", path: "없는 파일", script: "없는 npm 명령", env: "안 쓰는 설정 이름" } as const;

/** What the documents name that the code no longer has. Runs when asked; no AI. */
export function DocCheck({ settings, cwd }: { settings: RunnerSettings; cwd: string }) {
  const [done, setDone] = useState<{ cwd: string; r: Check } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const r = done?.cwd === cwd ? done.r : null;
  const files = r ? [...new Set(r.findings.map((f) => f.file))] : [];

  return (
    <section className="card space-y-2 px-3 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-0 flex-1 font-medium">문서와 코드 대조</h3>
        <button
          className="btn min-h-9 text-xs"
          disabled={busy || !cwd}
          onClick={async () => {
            setBusy(true);
            setErr(null);
            try {
              setDone({ cwd, r: await runnerFetch<Check>(settings, `/doccheck?cwd=${encodeURIComponent(cwd)}`) });
            } catch (e) {
              setErr((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "대조하는 중" : "대조하기"}
        </button>
      </div>
      <p className="text-xs text-muted">문서에 적힌 파일, 링크, npm 명령, 설정 이름이 지금도 있는지 봅니다. AI를 쓰지 않습니다.</p>
      {r && (
        <p className="text-xs">
          {r.total ? `문서 ${r.docs}개에서 ${r.total}곳이 맞지 않습니다. 고칠 후보이니 뜻을 보고 정하세요.` : `문서 ${r.docs}개에서 어긋난 곳을 찾지 못했습니다.`}
          {r.skipped > 0 && <span className="text-muted"> 지난 일을 적은 문서 {r.skipped}개는 뺐습니다.</span>}
        </p>
      )}
      {files.map((file) => (
        <details key={file} className="rounded border border-border px-3 py-2" open={files.length <= 3}>
          <summary className="cursor-pointer break-all text-xs">
            {file} <span className="text-muted">{r!.findings.filter((f) => f.file === file).length}곳</span>
          </summary>
          <ul className="mt-2 space-y-2 text-xs">
            {r!.findings
              .filter((f) => f.file === file)
              .map((f) => (
                <li key={`${f.line}${f.kind}${f.what}`}>
                  <p className="break-all">
                    <span className="text-warn">{KIND[f.kind]}</span> {f.what} <span className="text-muted">{f.line}줄</span>
                    {f.maybe && <span className="text-ok"> · 옮겨 간 곳일 수 있음: {f.maybe}</span>}
                  </p>
                  <p className="truncate text-muted">{f.text}</p>
                </li>
              ))}
          </ul>
        </details>
      ))}
      {err && <p className="text-xs text-danger">{err}</p>}
    </section>
  );
}
