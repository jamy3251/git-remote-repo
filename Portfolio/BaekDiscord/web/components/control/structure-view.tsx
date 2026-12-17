"use client";

import { useEffect, useState } from "react";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { RepoPicker, useRepos } from "./repo-picker";

interface Folder {
  folder: string;
  files: number;
}
interface Map_ {
  ref: string;
  files: number;
  roles: Array<{ role: string; label: string; files: number; folders: Folder[] }>;
  style: "feature" | "layer";
  truncated: boolean;
}
interface Violation {
  role: string;
  label: string;
  promised: string;
  folder: string;
  files: number;
}
interface Structure {
  current: string | null;
  refs: string[];
  map: Map_;
  promise: Record<string, string>;
  violations: Violation[];
}
interface Draft {
  title: string;
  why: string;
  options: Array<{ label: string; pros: string[]; cons: string[] }>;
  recommended: number | null;
}
interface Compare {
  a: Map_;
  b: Map_;
  folders: Array<{ role: string; label: string; onlyA: Folder[]; onlyB: Folder[]; mainA: string; mainB: string }>;
  moved: Array<{ name: string; a: string; b: string; same: boolean }>;
  names: Array<{ role: string; label: string; a: string; b: string }>;
  libs: Array<{ job: string; a: string[]; b: string[] }>;
  groupingDiffers: boolean;
  drafts: Draft[];
}
interface Plan {
  moves: Array<{ from: string; to: string }>;
  commands: string[];
  collisions: Array<{ from: string; to: string }>;
  leftovers: Array<{ folder: string; ref: string; files: string[] }>;
  warnings: string[];
}
interface Guide {
  file: string;
  action: "create" | "update" | "same" | "included" | "blocked";
  note: string | null;
  text: string | null;
}

const ACTION: Record<Guide["action"], string> = { create: "새로 만듦", update: "관리 구역만 바꿈", same: "이미 같음", included: "이미 포함", blocked: "건드리지 않음" };
const names = (l: Folder[], main: string) => l.map((f) => `${f.folder} (${f.files})`).join(", ") || main;

/**
 * 구조 맞추기: where each branch keeps screens, components, API and so on, what differs between two branches, the plan
 * to move to the agreed folders, and one guide text for everyone's AI. Nothing here moves files by itself.
 */
export function StructureView({ runner }: { runner: RunnerApi }) {
  const { settings, status, info } = runner;
  const { folders } = useRepos(runner);
  const [repo, setRepo] = useState("");
  const cwd = repo || folders[0] || "";
  const [data, setData] = useState<{ cwd: string; s: Structure } | null>(null);
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [cmp, setCmp] = useState<Compare | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [guide, setGuide] = useState<{ files: Guide[]; written: boolean } | null>(null);
  const [raised, setRaised] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const s = data?.cwd === cwd ? data.s : null;

  useEffect(() => {
    if (status !== "open" || info?.demo || !cwd) return;
    let stale = false;
    runnerFetch<Structure>(settings, `/structure?cwd=${encodeURIComponent(cwd)}`)
      .then((r) => {
        if (stale) return;
        setData({ cwd, s: r });
        setErr(null);
      })
      .catch((e: Error) => !stale && setErr(e.message));
    return () => {
      stale = true;
    };
  }, [status, info?.demo, settings, cwd]);

  function pickRepo(v: string) {
    setRepo(v);
    setCmp(null);
    setPlan(null);
    setGuide(null);
    setRaised([]);
    setA("");
    setB("");
  }

  async function act(fn: () => Promise<void>) {
    setBusy(true);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const left = a || s?.current || "";
  const compare = () =>
    act(async () => {
      const r = await runnerFetch<{ compare: Compare }>(settings, `/structure/compare?cwd=${encodeURIComponent(cwd)}&a=${encodeURIComponent(left)}&b=${encodeURIComponent(b)}`);
      setCmp(r.compare);
    });
  const makePlan = () =>
    act(async () => {
      const r = await runnerFetch<{ plan: Plan }>(settings, "/structure/plan", { method: "POST", body: JSON.stringify({ root: cwd, others: b ? [b] : [] }) });
      setPlan(r.plan);
    });
  const guideFiles = (write: boolean) =>
    act(async () => {
      const r = write
        ? await runnerFetch<{ files: Guide[] }>(settings, "/structure/guide", { method: "POST", body: JSON.stringify({ root: cwd }) })
        : await runnerFetch<{ files: Guide[] }>(settings, `/structure/guide?cwd=${encodeURIComponent(cwd)}`);
      setGuide({ files: r.files, written: write });
    });
  const raise = (d: Draft) =>
    act(async () => {
      await runnerFetch(settings, "/agenda", { method: "POST", body: JSON.stringify({ root: cwd, ...d }) });
      setRaised((x) => [...x, d.title]);
    });

  if (info?.demo) return <p className="card px-3 py-6 text-center text-sm text-muted">데모에서는 구조 맞추기를 쓸 수 없습니다.</p>;
  if (status !== "open") return <p className="card px-3 py-6 text-center text-sm text-muted">러너에 연결되면 표시됩니다</p>;

  const agreed = Object.entries(s?.promise ?? {});
  const nothing = cmp && !cmp.folders.length && !cmp.moved.length && !cmp.names.length && !cmp.libs.length && !cmp.groupingDiffers;

  return (
    <div className="space-y-3">
      <section className="card space-y-2 px-3 py-3">
        <RepoPicker id="structure-repo" value={cwd} onChange={pickRepo} folders={folders} />
        {err && (
          <p role="alert" className="text-xs text-danger">
            {err}
          </p>
        )}
      </section>

      {s && (
        <section className="card">
          <header className="border-b border-border px-3 py-2.5">
            <h3 className="text-sm font-medium">지금 구조 · {s.current ?? "HEAD"}</h3>
            <p className="mt-0.5 text-xs leading-5 text-muted">
              폴더 이름으로 읽은 역할입니다. {s.map.style === "feature" ? "기능별로 묶여 있습니다." : "종류별로 묶여 있습니다."}
              {s.map.truncated ? " 파일이 많아 일부만 읽었습니다." : ""}
            </p>
          </header>
          <ul className="divide-y divide-border/70 text-[13px]">
            {s.map.roles.map((r) => (
              <li key={r.role} className="flex flex-wrap gap-x-3 px-3 py-1.5">
                <span className="w-16 shrink-0 text-muted">{r.label}</span>
                <span className="min-w-0 flex-1 break-all font-mono text-xs leading-5">
                  {r.folders
                    .slice(0, 4)
                    .map((f) => `${f.folder} (${f.files})`)
                    .join(", ")}
                  {r.folders.length > 4 ? ` 외 ${r.folders.length - 4}곳` : ""}
                </span>
              </li>
            ))}
            {!s.map.roles.length && <li className="px-3 py-3 text-xs text-muted">역할을 알 수 있는 폴더가 없습니다.</li>}
          </ul>
          <div className="space-y-1 border-t border-border px-3 py-2.5 text-xs">
            {!agreed.length && <p className="text-muted">폴더 약속이 아직 없습니다. 기획 기준에 &quot;컴포넌트: web/components&quot;처럼 적으면 벗어난 곳을 찾아 줍니다.</p>}
            {agreed.length > 0 && !s.violations.length && <p className="text-ok">폴더 약속과 모두 맞습니다.</p>}
            {s.violations.map((v) => (
              <p key={`${v.role}${v.folder}`} className="text-warn">
                {v.label}: 약속은 {v.promised}, {v.folder}에 {v.files}개
              </p>
            ))}
            {s.violations.length > 0 && (
              <button className="btn mt-1 min-h-9 text-xs" disabled={busy} onClick={() => void makePlan()}>
                옮기기 계획 만들기
              </button>
            )}
          </div>
        </section>
      )}

      {plan && (
        <section className="card">
          <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5">
            <h3 className="text-sm font-medium">옮기기 계획 {plan.moves.length}개</h3>
            <span className="text-xs text-muted">DevHub는 옮기지 않습니다. 확인한 뒤 Git Bash에서 직접 돌리세요.</span>
            {plan.commands.length > 0 && (
              <button className="btn ml-auto min-h-9 text-xs" onClick={() => void act(() => navigator.clipboard.writeText(plan.commands.join("\n")))}>
                명령 복사
              </button>
            )}
          </header>
          <div className="space-y-2 px-3 py-2.5 text-xs">
            {plan.warnings.map((w) => (
              <p key={w} className="text-warn">
                {w}
              </p>
            ))}
            {plan.collisions.map((c) => (
              <p key={c.from} className="break-all text-danger">
                자리가 겹침: {c.from} → {c.to}
              </p>
            ))}
            {plan.leftovers.map((l) => (
              <p key={l.folder + l.ref} className="break-all text-muted">
                {l.folder}에 남는 파일({l.ref}): {l.files.slice(0, 5).join(", ")}
                {l.files.length > 5 ? ` 외 ${l.files.length - 5}개` : ""}
              </p>
            ))}
            {plan.commands.length > 0 && <pre className="max-h-60 overflow-auto rounded border border-border bg-surface-2 p-2 font-mono text-[11px]">{plan.commands.join("\n")}</pre>}
          </div>
        </section>
      )}

      {s && (
        <section className="card">
          <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5">
            <h3 className="text-sm font-medium">두 브랜치 비교</h3>
            <select className="input min-h-9 max-w-full text-xs" aria-label="왼쪽 브랜치" value={left} onChange={(e) => setA(e.target.value)}>
              {[...new Set([s.current ?? "HEAD", ...s.refs])].map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
            <select className="input min-h-9 max-w-full text-xs" aria-label="오른쪽 브랜치" value={b} onChange={(e) => setB(e.target.value)}>
              <option value="">비교할 브랜치</option>
              {s.refs
                .filter((r) => r !== left)
                .map((r) => (
                  <option key={r}>{r}</option>
                ))}
            </select>
            <button className="btn min-h-9 text-xs" disabled={busy || !b || b === left} onClick={() => void compare()}>
              비교
            </button>
          </header>
          {nothing && <p className="px-3 py-3 text-xs text-ok">갈린 곳이 없습니다.</p>}
          {cmp && !nothing && (
            <ul className="space-y-1 px-3 py-2.5 text-[13px]">
              <li className="text-xs text-muted">
                {cmp.a.ref} / {cmp.b.ref}
              </li>
              {cmp.folders.map((f) => (
                <li key={f.role} className="break-all">
                  {f.label} 폴더: <span className="font-mono text-xs">{names(f.onlyA, f.mainA)}</span> / <span className="font-mono text-xs">{names(f.onlyB, f.mainB)}</span>
                </li>
              ))}
              {cmp.moved.slice(0, 20).map((m) => (
                <li key={m.a} className="break-all">
                  같은 이름 다른 자리{m.same ? " (내용 같음)" : ""}: <span className="font-mono text-xs">{m.a}</span> / <span className="font-mono text-xs">{m.b}</span>
                </li>
              ))}
              {cmp.names.map((n) => (
                <li key={n.role}>
                  {n.label} 파일 이름: {n.a} / {n.b}
                </li>
              ))}
              {cmp.libs.map((l) => (
                <li key={l.job}>
                  {l.job}: {l.a.join(", ")} / {l.b.join(", ")}
                </li>
              ))}
              {cmp.groupingDiffers && <li>폴더 묶는 방식: {cmp.a.style === "feature" ? "기능별 / 종류별" : "종류별 / 기능별"}</li>}
            </ul>
          )}
          {cmp && cmp.drafts.length > 0 && (
            <div className="border-t border-border px-3 py-2.5">
              <p className="text-xs text-muted">팀이 정할 것</p>
              <ul className="mt-1.5 space-y-2.5">
                {cmp.drafts.map((d) => (
                  <li key={d.title} className="text-[13px]">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{d.title}</span>
                      <button className="btn ml-auto min-h-8 text-xs" disabled={busy || raised.includes(d.title)} onClick={() => void raise(d)}>
                        {raised.includes(d.title) ? "올렸습니다" : "안건으로 올리기"}
                      </button>
                    </div>
                    <p className="text-xs leading-5 text-muted">{d.why}</p>
                    {d.options.map((o, i) => (
                      <p key={o.label} className="text-xs leading-5">
                        {o.label}
                        {d.recommended === i && <span className="text-accent"> (옮길 것이 적음)</span>}
                        <span className="text-muted"> · {[...o.pros, ...o.cons].join(" · ")}</span>
                      </p>
                    ))}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {cwd && (
        <section className="card">
          <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5">
            <h3 className="text-sm font-medium">모든 AI가 읽는 안내</h3>
            <button className="btn ml-auto min-h-9 text-xs" disabled={busy} onClick={() => void guideFiles(false)}>
              미리보기
            </button>
            <p className="w-full text-xs leading-5 text-muted">기획 기준을 AGENTS.md와 CLAUDE.md의 관리 구역에 넣습니다. 사람이 쓴 부분은 그대로 둡니다.</p>
          </header>
          {guide && (
            <div className="space-y-2 px-3 py-2.5 text-[13px]">
              {guide.files.map((f) => (
                <details key={f.file}>
                  <summary className="cursor-pointer">
                    <span className="font-mono text-xs">{f.file}</span> <span className={f.action === "blocked" ? "text-danger" : "text-muted"}>{ACTION[f.action]}</span>
                    {f.note && <span className="text-xs text-muted"> · {f.note}</span>}
                  </summary>
                  {f.text && <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap rounded border border-border bg-surface-2 p-2 text-[11px]">{f.text}</pre>}
                </details>
              ))}
              {guide.written ? (
                <p className="text-xs text-ok">파일에 넣었습니다. 커밋하면 팀원의 AI도 읽습니다.</p>
              ) : (
                guide.files.some((f) => f.action === "create" || f.action === "update") && (
                  <button className="btn btn-primary min-h-9 text-xs" disabled={busy} onClick={() => void guideFiles(true)}>
                    파일에 넣기
                  </button>
                )
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
