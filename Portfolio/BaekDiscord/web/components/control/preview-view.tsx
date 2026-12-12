"use client";

import { useCallback, useEffect, useState } from "react";
import type { ChangeReport, PreviewRun, PreviewShot } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import type { RunnerSettings } from "@/lib/runner/settings";
import { API_PREFIX, runnerFetch } from "@/lib/runner/settings";
import { RepoPicker, useRepos, when } from "./repo-picker";

/**
 * 프리뷰: run the project (its dev script, or a folder with index.html, or an address already running on
 * this PC) and take PC and phone width shots with a hidden, muted browser. Shots can go on a report.
 */
export function PreviewView({ runner }: { runner: RunnerApi }) {
  const { settings, status, info } = runner;
  const { folders } = useRepos(runner);
  const [repo, setRepo] = useState("");
  const [url, setUrl] = useState("");
  const [sub, setSub] = useState("");
  const [runs, setRuns] = useState<PreviewRun[]>([]);
  const [reports, setReports] = useState<ChangeReport[]>([]);
  const [log, setLog] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const cwd = repo || folders[0] || "";

  const load = useCallback(() => runnerFetch<{ previews: PreviewRun[] }>(settings, "/previews").then((r) => setRuns(r.previews)), [settings]);
  useEffect(() => {
    if (status !== "open" || info?.demo) return;
    void load().catch(() => undefined);
  }, [status, info?.demo, load]);
  useEffect(() => {
    if (status !== "open" || !cwd || info?.demo) return;
    runnerFetch<{ reports: ChangeReport[] }>(settings, `/reports?cwd=${encodeURIComponent(cwd)}`)
      .then((r) => setReports(r.reports.filter((x) => x.status === "open" || x.status === "approved")))
      .catch(() => setReports([]));
  }, [settings, status, cwd, info?.demo]);

  async function act(key: string, route: string, body: Record<string, unknown>) {
    setBusy(key);
    setErr(null);
    try {
      const r = await runnerFetch<{ preview?: PreviewRun; log?: string[] }>(settings, route, { method: "POST", body: JSON.stringify(body) });
      if (r.log) setLog(r.log);
      if (r.preview?.state === "failed") setErr(r.preview.error);
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  if (info?.demo) return <p className="card px-3 py-6 text-center text-sm text-muted">데모에서는 미리보기를 쓸 수 없습니다.</p>;
  if (status !== "open") return <p className="card px-3 py-6 text-center text-sm text-muted">러너에 연결되면 표시됩니다</p>;

  return (
    <div className="space-y-3">
      <section className="card">
        <header className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-3 py-2.5">
          <h2 className="text-sm font-medium">프리뷰</h2>
          <span className="text-xs text-muted">프로젝트를 띄워 PC·폰 너비 화면을 찍습니다. 창은 뜨지 않고 소리도 나지 않습니다. 30분 쓰지 않으면 저절로 꺼집니다.</span>
        </header>
        <div className="space-y-2 px-3 py-2.5">
          <div className="flex gap-2">
            <RepoPicker id="pv-repo" value={repo} onChange={setRepo} folders={folders} />
          </div>
          <div className="flex flex-wrap gap-2">
            <input className="input min-h-10 min-w-0 flex-1 font-mono text-xs" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="이미 켜진 주소 (선택) http://localhost:3000" />
            <input className="input min-h-10 w-36 font-mono text-xs" value={sub} onChange={(e) => setSub(e.target.value)} placeholder="경로 (선택) /cart" />
            <button className="btn btn-primary min-h-10 text-xs" disabled={busy !== null || !cwd} onClick={() => void act("start", "/previews", { cwd, url, path: sub })}>
              {busy === "start" ? "띄우고 찍는 중…" : "띄우고 찍기"}
            </button>
          </div>
          <p className="text-[11px] text-muted">package.json의 dev·start 스크립트를 PORT를 정해 실행하고, 없으면 index.html이 있는 폴더를 바로 엽니다.</p>
          {err && <p className="whitespace-pre-wrap text-xs text-danger">{err}</p>}
          {log.length > 0 && (
            <details>
              <summary className="cursor-pointer text-[11px] text-muted">실행 출력</summary>
              <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap text-[11px] text-muted">{log.join("\n")}</pre>
            </details>
          )}
        </div>
      </section>

      {runs.map((r) => (
        <section key={r.id} className="card">
          <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5 text-xs">
            <span className={`badge ${r.state === "failed" ? "border-danger/60 text-danger" : r.state === "stopped" ? "" : "border-ok/60 text-ok"}`}>{r.state === "failed" ? "실패" : r.state === "stopped" ? "꺼짐" : "켜짐"}</span>
            <span className="min-w-0 flex-1 truncate font-mono" title={r.cwd}>
              {r.command} · {r.url}
            </span>
            <span className="text-muted">{when(r.startedAt)}</span>
            {(r.state === "ready" || r.state === "shot") && (
              <>
                <button className="btn min-h-8 text-xs" disabled={busy !== null} onClick={() => void act(`shoot${r.id}`, `/previews/${r.id}/shoot`, { path: sub })}>
                  다시 찍기
                </button>
                <button className="btn min-h-8 text-xs" disabled={busy !== null} onClick={() => void act(`stop${r.id}`, `/previews/${r.id}/stop`, {})}>
                  끄기
                </button>
              </>
            )}
          </header>
          {r.error && <p className="px-3 py-2 text-xs text-danger">{r.error}</p>}
          {r.shots.length > 0 && (
            <div className="space-y-2 px-3 py-2.5">
              <div className="grid items-start gap-3 sm:grid-cols-[2fr_1fr]">
                {r.shots.slice(0, 2).map((s) => (
                  <Shot key={s.file} settings={settings} id={r.id} shot={s} />
                ))}
              </div>
              {reports.length > 0 && r.root && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-muted">보고서에 붙이기</span>
                  {reports.slice(0, 6).map((rep) => (
                    <button key={rep.id} className="btn min-h-8 text-xs" disabled={busy !== null} onClick={() => void act(`att${rep.id}`, `/previews/${r.id}/attach`, { reportId: rep.id })} title={rep.id}>
                      {rep.title.slice(0, 30)}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      ))}
    </div>
  );
}

/** A shot behind the runner's token: fetched with it, shown from a blob URL. */
export function Shot({ settings, id, shot }: { settings: RunnerSettings; id: string; shot: PreviewShot }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let url: string | null = null;
    let stale = false;
    fetch(new URL(`${API_PREFIX}/previews/${id}/shot/${shot.file}`, settings.url).toString(), { headers: { authorization: `Bearer ${settings.token}`, "ngrok-skip-browser-warning": "1" } })
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => {
        if (!b || stale) return;
        url = URL.createObjectURL(b);
        setSrc(url);
      })
      .catch(() => undefined);
    return () => {
      stale = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [settings, id, shot.file]);
  return (
    <figure className="m-0 rounded border border-border bg-background p-1.5">
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element -- a blob URL of a local screenshot, not an optimizable asset
        <img src={src} alt={shot.name} className="block h-auto w-full rounded-sm" />
      ) : (
        <div className="aspect-video animate-pulse rounded-sm bg-border/40" />
      )}
      <figcaption className="mt-1 text-[11px] text-muted">
        {shot.name} · {shot.width}×{shot.height}
      </figcaption>
    </figure>
  );
}
