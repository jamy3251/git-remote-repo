"use client";

import { useDraft } from "@/lib/use-draft";
import { useCallback, useEffect, useState } from "react";
import type { ChangeReport, RepoChange, ReportStatus, ReportVerdict, SnapshotInfo } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { RepoPicker, useRepos, when } from "./repo-picker";

const STATUS: Record<ReportStatus, { text: string; cls: string }> = {
  open: { text: "검토 중", cls: "border-warn/60 text-warn" },
  approved: { text: "동의 받음", cls: "border-ok/60 text-ok" },
  rejected: { text: "반대 있음", cls: "border-danger/60 text-danger" },
  committed: { text: "커밋됨", cls: "border-accent/60 text-accent" },
  superseded: { text: "바뀜", cls: "border-border text-muted" },
};
const RISK = { low: { text: "위험 낮음", cls: "text-ok" }, mid: { text: "확인 필요", cls: "text-warn" }, high: { text: "위험 높음", cls: "text-danger" } } as const;
const CHANGE = { added: "새", modified: "수정", deleted: "삭제", renamed: "이름", untracked: "새" } as const;

export const approvals = (r: ChangeReport) => {
  const latest = new Map<string, { verdict: ReportVerdict; by: string }>();
  for (const v of r.reviews) if (v.kind === "person" && v.commit === r.snapshot.commit && (v.verdict === "approve" || v.verdict === "reject")) latest.set(v.by.toLowerCase(), v);
  return [...latest.values()].filter((v) => v.verdict === "approve" && v.by.toLowerCase() !== r.author.toLowerCase()).length;
};

/**
 * 변경 보고서: the files several people and AIs changed, pinned in a git snapshot, checked against the whole
 * repository and explained with code captures by the overall AI. Teammates read the page and agree, object,
 * comment or log that they read it; the change is committed exactly as read once enough agreed.
 */
export function ReportsView({ runner }: { runner: RunnerApi }) {
  const { settings, status, info } = runner;
  const open = status === "open";
  const { folders } = useRepos(runner);
  const [cwd, setCwd] = useState("");
  const repo = cwd || folders[0] || "";
  const [reports, setReports] = useState<ChangeReport[] | null>(null);
  const [pick, setPick] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    if (!open || info?.demo || !repo) return;
    let stale = false;
    const read = () =>
      runnerFetch<{ reports: ChangeReport[] }>(settings, `/reports?cwd=${encodeURIComponent(repo)}`)
        .then((r) => {
          if (stale) return;
          setReports(r.reports);
          setErr(null);
        })
        .catch((e: Error) => !stale && (setReports([]), setErr(e.message)));
    void read();
    const t = setInterval(read, 8000);
    return () => {
      stale = true;
      clearInterval(t);
    };
  }, [open, info?.demo, settings, repo, tick]);

  if (info?.demo) return <p className="card px-3 py-6 text-center text-sm text-muted">데모에서는 변경 보고서를 쓸 수 없습니다.</p>;
  const current = reports?.find((r) => r.id === pick) ?? null;

  return (
    <section className="card">
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-3 py-2.5">
        <h2 className="text-sm font-medium">변경 보고서</h2>
        <span className="text-xs text-muted">총괄 AI가 바뀐 파일을 저장소 전체와 대조해 보고서를 쓰고, 팀이 읽고 동의하면 그대로 커밋합니다.</span>
      </header>
      {!open && <p className="px-3 py-6 text-center text-sm text-muted">러너에 연결되면 표시됩니다</p>}
      {open && (
        <>
          <div className="flex flex-wrap gap-2 border-b border-border px-3 py-2.5">
            <RepoPicker id="report-repos" value={repo} onChange={(v) => (setCwd(v), setPick(null))} folders={folders} />
          </div>
          {err && <p className="px-3 py-2 text-xs text-danger">{err}</p>}
          {current ? (
            <ReportDetail key={current.id} r={current} repo={repo} runner={runner} onBack={() => setPick(null)} onChanged={refresh} onOpen={setPick} />
          ) : (
            <>
              {repo && !err && <NewReport runner={runner} repo={repo} onMade={(id) => (refresh(), setPick(id))} />}
              <ul className="divide-y divide-border/70">
                {reports?.length === 0 && !err && <li className="px-3 py-4 text-center text-xs text-muted">아직 보고서가 없습니다.</li>}
                {reports?.map((r) => (
                  <li key={r.id}>
                    <button className="flex w-full flex-col gap-0.5 px-3 py-2.5 text-left hover:bg-surface-2" onClick={() => setPick(r.id)}>
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className={`badge ${STATUS[r.status].cls}`}>{STATUS[r.status].text}</span>
                        <span className={`text-[11px] ${RISK[r.risk].cls}`}>{RISK[r.risk].text}</span>
                        <span className="min-w-0 flex-1 truncate text-sm">{r.title}</span>
                      </span>
                      <span className="text-[11px] text-muted">
                        {r.author} · {when(r.createdAt)} · 파일 {r.files.length}개 +{r.insertions} −{r.deletions} · 동의 {approvals(r)}/{r.requiredApprovals}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              {repo && !err && <Snapshots runner={runner} repo={repo} />}
            </>
          )}
        </>
      )}
    </section>
  );
}

function NewReport({ runner, repo, onMade }: { runner: RunnerApi; repo: string; onMade: (id: string) => void }) {
  const [changes, setChanges] = useState<RepoChange[] | null>(null);
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const [title, setTitle] = useState("");
  const [note, setNote] = useDraft("report:new:note");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(() => {
    runnerFetch<{ changes: RepoChange[] }>(runner.settings, `/repo/changes?cwd=${encodeURIComponent(repo)}`)
      .then((r) => setChanges(r.changes))
      .catch((e: Error) => setErr(e.message));
  }, [runner.settings, repo]);
  useEffect(load, [load]);

  async function make() {
    setBusy(true);
    setErr(null);
    try {
      const paths = changes!.map((c) => c.path).filter((p) => !skip.has(p));
      const r = await runnerFetch<{ report: ChangeReport }>(runner.settings, "/reports", { method: "POST", body: JSON.stringify({ cwd: repo, paths, title, note }) });
      setTitle("");
      setNote("");
      onMade(r.report.id);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const chosen = changes ? changes.length - changes.filter((c) => skip.has(c.path)).length : 0;
  return (
    <details className="border-b border-border px-3 py-2.5" open={!!changes?.length}>
      <summary className="cursor-pointer text-xs text-muted">
        새 보고서 · 바뀐 파일 {changes?.length ?? "…"}개{" "}
        <button className="ml-2 underline" onClick={(e) => (e.preventDefault(), load())}>
          다시 읽기
        </button>
      </summary>
      {changes && changes.length === 0 && <p className="mt-2 text-xs text-muted">바뀐 파일이 없습니다.</p>}
      {changes && changes.length > 0 && (
        <div className="mt-2 space-y-2">
          <ul className="max-h-48 space-y-0.5 overflow-y-auto">
            {changes.map((c) => (
              <li key={c.path}>
                <label className="flex min-h-8 items-center gap-2 text-xs">
                  <input type="checkbox" checked={!skip.has(c.path)} onChange={(e) => setSkip((s) => { const n = new Set(s); if (e.target.checked) n.delete(c.path); else n.add(c.path); return n; })} />
                  <span className="w-7 text-[11px] text-muted">{CHANGE[c.status]}</span>
                  <span className="truncate font-mono">{c.path}</span>
                </label>
              </li>
            ))}
          </ul>
          <input className="input min-h-10 w-full text-sm" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="한 줄 제목 (비우면 총괄 AI가 씀)" />
          <textarea className="input min-h-16 w-full text-sm" value={note} onChange={(e) => setNote(e.target.value)} placeholder="무엇을 왜 바꿨는지, 확인한 것 (선택)" />
          <div className="flex items-center gap-2">
            <button className="btn btn-primary min-h-10 text-xs" disabled={busy || chosen === 0} onClick={() => void make()}>
              {busy ? "대조하고 쓰는 중…" : `${chosen}개 파일로 보고서 만들기`}
            </button>
            <span className="text-[11px] text-muted">바뀐 내용은 git 숨은 ref에 임시 저장되고, 브랜치와 파일은 그대로입니다.</span>
          </div>
        </div>
      )}
      {err && <p className="mt-2 text-xs text-danger">{err}</p>}
    </details>
  );
}

function ReportDetail({ r, repo, runner, onBack, onChanged, onOpen }: { r: ChangeReport; repo: string; runner: RunnerApi; onBack: () => void; onChanged: () => void; onOpen: (id: string) => void }) {
  const [html, setHtml] = useState<string | null>(null);
  const [full, setFull] = useState<ChangeReport>(r);
  const [note, setNote] = useDraft(`report:${r.id}:note`);
  const [message, setMessage] = useState(r.commitMessage);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [shotTick, setShotTick] = useState(0);
  const q = `?cwd=${encodeURIComponent(repo)}`;

  useEffect(() => {
    let stale = false;
    runnerFetch<{ report: ChangeReport }>(runner.settings, `/reports/${r.id}${q}`).then((x) => !stale && setFull(x.report)).catch(() => undefined);
    fetch(new URL(`/runner/reports/${r.id}/html${q}`, runner.settings.url).toString(), { headers: { authorization: `Bearer ${runner.settings.token}`, "ngrok-skip-browser-warning": "1" } })
      .then((res) => (res.ok ? res.text() : Promise.reject(new Error(`${res.status}`))))
      .then((t) => !stale && setHtml(t))
      .catch((e: Error) => !stale && setErr(`보고서 화면을 읽지 못했습니다: ${e.message}`));
    return () => {
      stale = true;
    };
  }, [r.id, r.reviews.length, r.status, q, runner.settings, shotTick]);

  async function call(key: string, route: string, body: Record<string, unknown>) {
    setBusy(key);
    setErr(null);
    try {
      const x = await runnerFetch<{ report: ChangeReport }>(runner.settings, route, { method: "POST", body: JSON.stringify({ cwd: repo, ...body }) });
      setNote("");
      onChanged();
      if (x.report.id !== r.id) onOpen(x.report.id);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  async function shoot() {
    setBusy("shoot");
    setErr(null);
    try {
      const x = await runnerFetch<{ preview: { state: string; error: string | null } }>(runner.settings, "/previews", { method: "POST", body: JSON.stringify({ cwd: repo, reportId: r.id }) });
      if (x.preview.state === "failed") setErr(`미리보기 실패: ${x.preview.error ?? ""}`);
      setShotTick((n) => n + 1);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  const review = (verdict: ReportVerdict) => void call(verdict, `/reports/${r.id}/review`, { verdict, note });
  const popOut = () => {
    if (!html) return;
    const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    window.open(url, "_blank", "noopener");
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };
  const live = full.status === "open" || full.status === "approved" || full.status === "rejected";
  const stale = full.freshness && !full.freshness.fresh;
  const blocking = full.findings.filter((f) => f.blocks);

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <button className="btn min-h-9 text-xs" onClick={onBack}>
          목록
        </button>
        <span className={`badge ${STATUS[full.status].cls}`}>{STATUS[full.status].text}</span>
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{full.title}</span>
        <button className="btn min-h-9 text-xs" disabled={busy !== null} onClick={() => void shoot()} title="프로젝트를 띄워 PC·폰 화면을 찍고 이 보고서에 붙입니다. 동의는 그대로입니다.">
          {busy === "shoot" ? "찍는 중…" : full.previews?.length ? "실행 화면 다시 찍기" : "실행 화면 붙이기"}
        </button>
        <button className="btn min-h-9 text-xs" disabled={!html} onClick={popOut}>
          새 창으로
        </button>
      </div>
      {stale && (
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2 text-xs text-warn">
          <span className="min-w-0 flex-1">보고서를 만든 뒤 파일이 바뀌었습니다({[...(full.freshness?.changed ?? []), ...(full.freshness?.baseMoved ?? [])].slice(0, 3).join(", ")}). 이대로는 동의·커밋할 수 없습니다.</span>
          <button className="btn min-h-9 text-xs" disabled={busy !== null} onClick={() => void call("rebuild", `/reports/${r.id}/rebuild`, {})}>
            {busy === "rebuild" ? "다시 쓰는 중…" : "다시 만들기"}
          </button>
        </div>
      )}
      {html ? <iframe title="변경 보고서" sandbox="" srcDoc={html} className="block h-[70vh] w-full border-0 bg-background" /> : <p className="px-3 py-6 text-center text-sm text-muted">보고서를 읽는 중…</p>}
      {live && (
        <div className="space-y-2 border-t border-border px-3 py-2.5">
          <textarea className="input min-h-16 w-full text-sm" value={note} onChange={(e) => setNote(e.target.value)} placeholder="의견 (반대할 때는 이유 필수)" />
          <div className="flex flex-wrap gap-2">
            <button className="btn btn-primary min-h-10 text-xs" disabled={busy !== null || !!stale} onClick={() => review("approve")}>
              동의
            </button>
            <button className="btn min-h-10 text-xs" disabled={busy !== null || !note.trim()} onClick={() => review("comment")}>
              의견 남기기
            </button>
            <button className="btn min-h-10 text-xs" disabled={busy !== null} onClick={() => review("ack")} title="동의·반대 없이 읽었다는 기록만 남깁니다">
              읽음 기록
            </button>
            <button className="btn btn-danger ml-auto min-h-10 text-xs" disabled={busy !== null || !note.trim()} onClick={() => review("reject")}>
              반대
            </button>
          </div>
          <p className="text-[11px] text-muted">
            동의 {approvals(full)}/{full.requiredApprovals}명 · 작성자({full.author})는 자기 보고서에 동의할 수 없습니다. 의견과 기록은 보고서와 log.jsonl에 남고 커밋 때 함께 저장됩니다.
          </p>
        </div>
      )}
      {full.status === "approved" && (
        <div className="space-y-2 border-t border-border px-3 py-2.5">
          <span className="label">커밋 메시지</span>
          <textarea className="input min-h-24 w-full font-mono text-xs" value={message} onChange={(e) => setMessage(e.target.value)} />
          {blocking.length > 0 && <p className="text-xs text-danger">커밋을 막는 문제: {blocking.map((f) => f.text).join(" / ")}</p>}
          <button className="btn btn-primary min-h-10 text-xs" disabled={busy !== null || !!stale || blocking.length > 0} onClick={() => void call("commit", `/reports/${r.id}/commit`, { message })}>
            {busy === "commit" ? "커밋하는 중…" : "검토한 그대로 커밋"}
          </button>
          <p className="text-[11px] text-muted">검토받은 스냅샷과 지금 파일이 같을 때만 커밋합니다. 다른 사람이 스테이징해 둔 파일은 건드리지 않습니다.</p>
        </div>
      )}
      {err && <p className="px-3 py-2 text-xs text-danger">{err}</p>}
    </div>
  );
}

function Snapshots({ runner, repo }: { runner: RunnerApi; repo: string }) {
  const [list, setList] = useState<SnapshotInfo[] | null>(null);
  const [msg, setMsg] = useState("");
  const [armed, setArmed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState<string | null>(null);
  const load = useCallback(() => {
    runnerFetch<{ snapshots: SnapshotInfo[] }>(runner.settings, `/snapshots?cwd=${encodeURIComponent(repo)}`)
      .then((r) => setList(r.snapshots))
      .catch(() => setList([]));
  }, [runner.settings, repo]);

  async function act(route: string, body: Record<string, unknown>, done: (x: unknown) => string) {
    setBusy(true);
    setInfo(null);
    try {
      const x = await runnerFetch<unknown>(runner.settings, route, { method: "POST", body: JSON.stringify({ cwd: repo, ...body }) });
      setInfo(done(x));
      setArmed(null);
      load();
    } catch (e) {
      setInfo((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="border-t border-border px-3 py-2.5" onToggle={(e) => (e.currentTarget as HTMLDetailsElement).open && list === null && load()}>
      <summary className="cursor-pointer text-xs text-muted">임시 저장 (git 숨은 ref)</summary>
      <div className="mt-2 space-y-2">
        <div className="flex gap-2">
          <input className="input min-h-10 min-w-0 flex-1 text-sm" value={msg} onChange={(e) => setMsg(e.target.value)} placeholder="무엇을 저장하는지 한 줄" />
          <button className="btn min-h-10 text-xs" disabled={busy} onClick={() => void act("/snapshots", { message: msg || "임시 저장" }, (x) => `저장했습니다: ${(x as { snapshot: SnapshotInfo }).snapshot.id}`)}>
            지금 저장
          </button>
        </div>
        <p className="text-[11px] text-muted">브랜치·파일·스테이징은 그대로 두고 바뀐 파일을 refs/devhub/snapshots에 커밋으로 남깁니다. 팀과 나누려면 git push origin &apos;refs/devhub/*:refs/devhub/*&apos;.</p>
        {info && <p className="text-xs text-foreground/80">{info}</p>}
        <ul className="space-y-1">
          {list?.length === 0 && <li className="text-xs text-muted">임시 저장이 없습니다.</li>}
          {list?.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-mono text-[11px] text-muted">{s.commit.slice(0, 8)}</span>
              <span className="min-w-0 flex-1 truncate">{s.message}</span>
              <span className="text-[11px] text-muted">
                {s.author} · {when(s.at)}
              </span>
              {armed === s.id ? (
                <button className="btn btn-danger min-h-9 text-xs" disabled={busy} onClick={() => void act(`/snapshots/${s.id}/restore`, {}, (x) => { const r = x as { restored: string[]; backup: SnapshotInfo | null }; return `파일 ${r.restored.length}개를 되돌렸습니다${r.backup ? ` (되돌리기 전 상태: ${r.backup.id})` : ""}`; })}>
                  정말 되돌리기
                </button>
              ) : (
                <button className="btn min-h-9 text-xs" onClick={() => setArmed(s.id)}>
                  파일 되돌리기
                </button>
              )}
              <button className="btn min-h-9 text-xs" disabled={busy} onClick={() => void act(`/snapshots/${s.id}/drop`, {}, () => "지웠습니다")}>
                지우기
              </button>
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
}
