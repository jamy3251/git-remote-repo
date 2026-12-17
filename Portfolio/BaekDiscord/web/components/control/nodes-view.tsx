"use client";

import { useEffect, useState } from "react";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { RepoPicker, useRepos, when } from "./repo-picker";

interface Device {
  id: string;
  name: string;
  lastSeenAt: number | null;
  busy: boolean;
  online: boolean;
  caps: { os: string; cpus: number; ramGb: number; gpu: string | null; node: string; models: string[]; allow: string[]; allowPrefix: string[]; idleOnly: boolean } | null;
}
type JobState = "queued" | "running" | "done" | "failed" | "cancelled";
interface Job {
  id: string;
  kind: "run" | "ask";
  title: string;
  sha: string | null;
  prompt: string | null;
  state: JobState;
  ranOn: string | null;
  log: string;
  note: string | null;
  waiting: string | null;
  by: string;
  createdAt: number;
}

const STATE: Record<JobState, { label: string; cls: string }> = {
  queued: { label: "기다림", cls: "border-border text-muted" },
  running: { label: "하는 중", cls: "border-warn/60 text-warn" },
  done: { label: "끝", cls: "border-ok/60 text-ok" },
  failed: { label: "실패", cls: "border-danger/60 text-danger" },
  cancelled: { label: "취소", cls: "border-border text-muted" },
};
const POLL_MS = 4000;

/** 남는 기기: spare PCs and old phones that fetch tests and local-model questions from this runner and send back the result. */
export function NodesView({ runner }: { runner: RunnerApi }) {
  const { settings, status, info } = runner;
  const { folders } = useRepos(runner);
  const [repo, setRepo] = useState("");
  const cwd = repo || folders[0] || "";
  const [devices, setDevices] = useState<Device[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [name, setName] = useState("");
  const [fresh, setFresh] = useState<{ name: string; token: string } | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [kind, setKind] = useState<"run" | "ask">("run");
  const [commands, setCommands] = useState("");
  const [commit, setCommit] = useState("");
  const [prompt, setPrompt] = useState("");
  const [nodeId, setNodeId] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const off = status !== "open" || Boolean(info?.demo);

  useEffect(() => {
    if (off) return;
    let stale = false;
    const load = () =>
      Promise.all([runnerFetch<{ nodes: Device[] }>(settings, "/nodes"), runnerFetch<{ jobs: Job[] }>(settings, "/nodes/jobs")])
        .then(([n, j]) => {
          if (stale) return;
          setDevices(n.nodes);
          setJobs(j.jobs);
        })
        .catch((e: Error) => !stale && setErr(e.message));
    void load();
    const t = setInterval(() => void load(), POLL_MS);
    return () => {
      stale = true;
      clearInterval(t);
    };
  }, [off, settings, tick]);

  async function act<T>(route: string, body: unknown, then?: (r: T) => void) {
    setBusy(true);
    try {
      const r = await runnerFetch<T>(settings, route, { method: "POST", body: JSON.stringify(body) });
      then?.(r);
      setErr(null);
      setTick((n) => n + 1);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (info?.demo) return <p className="card px-3 py-6 text-center text-sm text-muted">데모에서는 남는 기기를 쓸 수 없습니다.</p>;
  if (status !== "open") return <p className="card px-3 py-6 text-center text-sm text-muted">러너에 연결되면 표시됩니다</p>;

  const lines = commands
    .split("\n")
    .map((c) => c.trim())
    .filter(Boolean);
  const ready = Boolean(cwd) && (kind === "run" ? lines.length > 0 : Boolean(prompt.trim()));
  const knownCommands = [...new Set(devices.flatMap((d) => d.caps?.allow ?? []))].slice(0, 8);
  const submit = () =>
    void act<{ job: Job }>("/nodes/jobs", kind === "run" ? { cwd, kind, commands: lines, commit, nodeId } : { cwd, kind, prompt, nodeId }, (r) => {
      setOpen(r.job.id);
      if (kind === "ask") setPrompt("");
    });

  return (
    <div className="space-y-3">
      {err && <p className="text-xs text-danger">{err}</p>}

      <section className="card">
        <header className="border-b border-border px-3 py-2.5">
          <h3 className="text-sm font-medium">기기 {devices.length}대</h3>
          <p className="mt-0.5 text-xs leading-5 text-muted">
            쉬는 PC나 공기계가 일을 가져가 돌리고 결과를 보냅니다. 기기에서 돌릴 수 있는 명령은 그 기기가 정합니다. 코드를 따로 가두지 않으니 우리 팀 코드만 맡기세요.
          </p>
        </header>
        <ul className="divide-y divide-border/70">
          {devices.map((d) => (
            <li key={d.id} className="space-y-1 px-3 py-2.5 text-[13px]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{d.name}</span>
                <span className={`rounded border px-1 text-[10px] ${d.online ? (d.busy ? "border-warn/60 text-warn" : "border-ok/60 text-ok") : "border-border text-muted"}`}>{d.online ? (d.busy ? "사용 중" : "쉬는 중") : "꺼짐"}</span>
                <span className="text-xs text-muted">{d.lastSeenAt ? `마지막 소식 ${when(d.lastSeenAt)}` : "아직 연결된 적 없음"}</span>
                <span className="ml-auto flex gap-1">
                  {revoking === d.id ? (
                    <>
                      <button className="btn min-h-8 text-xs text-danger" disabled={busy} onClick={() => void act(`/nodes/${d.id}/revoke`, {}, () => setRevoking(null))}>
                        정말 거둬들이기
                      </button>
                      <button className="btn min-h-8 text-xs" onClick={() => setRevoking(null)}>
                        그대로 두기
                      </button>
                    </>
                  ) : (
                    <button className="btn min-h-8 text-xs" onClick={() => setRevoking(d.id)}>
                      거둬들이기
                    </button>
                  )}
                </span>
              </div>
              {d.caps && (
                <p className="text-xs text-muted">
                  {d.caps.os} · CPU {d.caps.cpus || "알 수 없음"} · 메모리 {d.caps.ramGb}GB{d.caps.gpu ? ` · ${d.caps.gpu}` : ""} · Node {d.caps.node}
                  {d.caps.idleOnly ? " · 쉴 때만 일함" : ""}
                  {d.caps.models.length ? ` · 로컬 모델 ${d.caps.models.join(", ")}` : ""}
                </p>
              )}
              {d.caps && (
                <p className="text-xs text-muted">
                  허용한 명령:{" "}
                  <span className="font-mono">{[...d.caps.allow, ...d.caps.allowPrefix.map((p) => `${p} …`)].join(" / ") || "없음"}</span>
                </p>
              )}
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap items-center gap-2 border-t border-border px-3 py-2.5">
          <input className="input min-h-9 w-52 text-sm" value={name} placeholder="기기 이름 (예: 거실 노트북)" onChange={(e) => setName(e.target.value)} />
          <button
            className="btn btn-primary min-h-9 text-xs"
            disabled={busy || !name.trim()}
            onClick={() =>
              void act<{ node: Device; token: string }>("/nodes", { name }, (r) => {
                setFresh({ name: r.node.name, token: r.token });
                setName("");
              })
            }
          >
            기기 등록
          </button>
        </div>
        {fresh && (
          <div className="space-y-2 border-t border-border px-3 py-2.5 text-xs">
            <p>
              <span className="font-medium">{fresh.name}</span> 토큰입니다. 지금 한 번만 보입니다.
            </p>
            <p className="break-all rounded bg-surface-2 px-2 py-1.5 font-mono">{fresh.token}</p>
            <p className="leading-5 text-muted">
              그 기기에 Node 18 이상을 깔고(안드로이드는 Termux) runner/bin/devhub-node.mjs 파일 하나를 옮깁니다. 토큰을 token.txt에 저장한 뒤 아래를 실행합니다. --allow 뒤에는 그 기기에서 돌려도 되는 명령을 적습니다.
            </p>
            <pre className="overflow-x-auto rounded bg-surface-2 px-2 py-1.5 font-mono">{`node devhub-node.mjs --hub ${settings.url.replace(/^ws/, "http")} --token-file token.txt --allow "npm ci" --allow "npm test" --idle-only`}</pre>
            {/(localhost|127\.0\.0\.1)/.test(settings.url) && <p className="text-warn">지금 주소는 이 PC 안에서만 열립니다. 다른 기기에서는 원격 접속의 주소(https)로 바꿔 넣으세요.</p>}
            <button className="btn min-h-8 text-xs" onClick={() => setFresh(null)}>
              옮겼습니다
            </button>
          </div>
        )}
      </section>

      <section className="card">
        <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5">
          <h3 className="text-sm font-medium">맡기기</h3>
          {(["run", "ask"] as const).map((k) => (
            <button key={k} aria-pressed={kind === k} className={`rounded px-2 py-1 text-xs ${kind === k ? "bg-surface-2" : "text-muted"}`} onClick={() => setKind(k)}>
              {k === "run" ? "명령 돌리기" : "로컬 모델에 묻기"}
            </button>
          ))}
        </header>
        <div className="space-y-2 px-3 py-2.5">
          <div className="flex flex-wrap gap-2">
            <RepoPicker id="nodes-repo" value={cwd} onChange={setRepo} folders={folders} />
            {kind === "run" && <input className="input min-h-10 w-44 font-mono text-xs" value={commit} placeholder="커밋 (비우면 HEAD)" onChange={(e) => setCommit(e.target.value)} />}
            <select className="input min-h-10 w-40 text-xs" value={nodeId} aria-label="맡길 기기" onChange={(e) => setNodeId(e.target.value)}>
              <option value="">아무 기기나</option>
              {devices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </div>
          {kind === "run" ? (
            <>
              <textarea className="input min-h-20 w-full font-mono text-xs" value={commands} placeholder={"한 줄에 명령 하나 (5개까지)\nnpm ci\nnpm test"} onChange={(e) => setCommands(e.target.value)} />
              {knownCommands.length > 0 && (
                <p className="flex flex-wrap items-center gap-1 text-xs text-muted">
                  기기가 허용한 명령:
                  {knownCommands.map((c) => (
                    <button key={c} className="rounded border border-border px-1.5 py-0.5 font-mono hover:bg-surface-2" onClick={() => setCommands((t) => (t.trim() ? `${t.trimEnd()}\n${c}` : c))}>
                      {c}
                    </button>
                  ))}
                </p>
              )}
              <p className="text-xs text-muted">커밋된 파일만 보냅니다. .env와 키 파일은 커밋돼 있어도 빼고, 커밋하지 않은 변경은 가지 않습니다.</p>
            </>
          ) : (
            <textarea className="input min-h-24 w-full text-sm" value={prompt} placeholder="그 기기의 로컬 모델에 물을 내용" onChange={(e) => setPrompt(e.target.value)} />
          )}
          <button className="btn btn-primary min-h-9 text-xs" disabled={busy || !ready} onClick={submit}>
            맡기기
          </button>
        </div>
      </section>

      <section className="card">
        <header className="border-b border-border px-3 py-2.5">
          <h3 className="text-sm font-medium">맡긴 일</h3>
        </header>
        <ul className="divide-y divide-border/70">
          {jobs.slice(0, 30).map((j) => (
            <li key={j.id}>
              <button className="flex w-full flex-wrap items-baseline gap-2 px-3 py-2 text-left text-[13px] hover:bg-surface-2" aria-expanded={open === j.id} onClick={() => setOpen(open === j.id ? null : j.id)}>
                <span className={`rounded border px-1 text-[10px] ${STATE[j.state].cls}`}>{STATE[j.state].label}</span>
                <span className="min-w-0 flex-1 truncate">{j.title}</span>
                <span className="text-[11px] text-muted">
                  {j.ranOn ? `${j.ranOn} · ` : ""}
                  {j.by} · {when(j.createdAt)}
                </span>
              </button>
              {(j.waiting || j.note) && <p className="px-3 pb-2 text-xs text-muted">{[j.note, j.waiting].filter(Boolean).join(" · ")}</p>}
              {open === j.id && (
                <div className="space-y-2 px-3 pb-2.5 text-xs">
                  {j.sha && <p className="font-mono text-muted">커밋 {j.sha.slice(0, 10)}</p>}
                  {j.prompt && <p className="whitespace-pre-wrap text-muted">{j.prompt}</p>}
                  <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded bg-surface-2 px-2 py-1.5 font-mono">{j.log || "아직 출력이 없습니다"}</pre>
                  {(j.state === "queued" || j.state === "running") && (
                    <button className="btn min-h-8 text-xs" disabled={busy} onClick={() => void act(`/nodes/jobs/${j.id}/cancel`, {})}>
                      취소
                    </button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
        {!jobs.length && <p className="px-3 py-3 text-xs text-muted">아직 맡긴 일이 없습니다.</p>}
      </section>
    </div>
  );
}
