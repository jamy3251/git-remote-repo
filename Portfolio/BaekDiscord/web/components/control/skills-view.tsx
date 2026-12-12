"use client";

import { useCallback, useEffect, useState } from "react";
import type { SharedSkill, SkillLogEntry, SkillVersion } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { RepoPicker, useRepos, when } from "./repo-picker";

type Data = { skills: SharedSkill[]; unregistered: string[]; personal: Array<{ name: string; description: string }>; log: SkillLogEntry[] };
type Usage = { used: Array<{ name: string; uses: number; lastAt: number; projects: string[] }>; shared: Array<{ root: string; project: string; name: string; installed: boolean; current: number | null }> };
type Draft = { name: string; description: string; content: string; why: string };
type Row = { t: " " | "+" | "-"; text: string };
const EVENT: Record<SkillLogEntry["event"], string> = { proposed: "제안", approved: "승인", rejected: "거절", installed: "설치", imported: "내 스킬에서 가져옴", exported: "내 스킬로 받음" };
const STATE: Record<SkillVersion["state"], string> = { proposed: "text-warn", approved: "text-ok", rejected: "text-muted line-through" };

/**
 * 스킬 공유: Claude Code skills the people and AIs of a project share. Every edit is a version with who and
 * why; someone other than its writer approves it, and the approved one is installed in .claude/skills.
 */
export function SkillsView({ runner }: { runner: RunnerApi }) {
  const { settings, status, info } = runner;
  const open = status === "open";
  const { folders } = useRepos(runner);
  const [cwd, setCwd] = useState("");
  const repo = cwd || folders[0] || "";
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [edit, setEdit] = useState<{ name: string; description: string; content: string; note: string } | null>(null);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((n) => n + 1), []);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  const [suggesting, setSuggesting] = useState(false);
  const [shareTo, setShareTo] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open || info?.demo) return;
    runnerFetch<Usage>(settings, "/skills/usage")
      .then(setUsage)
      .catch(() => undefined);
  }, [open, info?.demo, settings, tick]);
  const usesOf = (name: string) => usage?.used.find((u) => u.name === name);
  const otherRoots = [...new Set([...folders, ...(usage?.shared.map((x) => x.root) ?? [])])].filter((f) => f !== repo);

  useEffect(() => {
    if (!open || info?.demo || !repo) return;
    let stale = false;
    runnerFetch<Data>(settings, `/skills?cwd=${encodeURIComponent(repo)}`)
      .then((r) => !stale && (setData(r), setErr(null)))
      .catch((e: Error) => !stale && (setData(null), setErr(e.message)));
    return () => {
      stale = true;
    };
  }, [open, info?.demo, settings, repo, tick]);

  async function post(route: string, body: Record<string, unknown>) {
    setErr(null);
    try {
      await runnerFetch(settings, route, { method: "POST", body: JSON.stringify({ cwd: repo, ...body }) });
      refresh();
      return true;
    } catch (e) {
      setErr((e as Error).message);
      return false;
    }
  }

  async function startEdit(s: SharedSkill | null) {
    if (!s) return setEdit({ name: "", description: "", content: "", note: "" });
    try {
      const r = await runnerFetch<{ content: string }>(settings, `/skills/${s.name}/content?cwd=${encodeURIComponent(repo)}`);
      setEdit({ name: s.name, description: s.description, content: r.content.replace(/^---[\s\S]*?---\s*/, ""), note: "" });
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  if (info?.demo) return <p className="card px-3 py-6 text-center text-sm text-muted">데모에서는 스킬 공유를 쓸 수 없습니다.</p>;

  return (
    <section className="card">
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-3 py-2.5">
        <h2 className="text-sm font-medium">스킬 공유</h2>
        <span className="text-xs text-muted">사람과 AI가 SKILL.md를 함께 고칩니다. 올린 사람이 아닌 사람이 승인하면 .claude/skills에 설치됩니다.</span>
      </header>
      {!open && <p className="px-3 py-6 text-center text-sm text-muted">러너에 연결되면 표시됩니다</p>}
      {open && (
        <>
          <div className="flex flex-wrap gap-2 border-b border-border px-3 py-2.5">
            <RepoPicker id="skill-repos" value={repo} onChange={setCwd} folders={folders} />
            <button className="btn min-h-10 text-xs" onClick={() => void startEdit(null)}>
              새 스킬
            </button>
          </div>
          {err && <p className="px-3 py-2 text-xs text-danger">{err}</p>}
          {edit && (
            <div className="space-y-2 border-b border-border px-3 py-2.5">
              <input className="input min-h-10 w-full font-mono text-sm" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="이름 (영어 소문자-하이픈)" />
              <input className="input min-h-10 w-full text-sm" value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} placeholder="언제 쓰는지 (AI가 이 설명을 보고 고릅니다)" />
              <textarea className="input min-h-40 w-full font-mono text-xs" value={edit.content} onChange={(e) => setEdit({ ...edit, content: e.target.value })} placeholder="스킬 본문 (마크다운)" />
              <input className="input min-h-10 w-full text-sm" value={edit.note} onChange={(e) => setEdit({ ...edit, note: e.target.value })} placeholder="무엇을 왜 바꿨는지 (변경 기록에 남음)" />
              <div className="flex gap-2">
                <button className="btn btn-primary min-h-10 text-xs" disabled={!edit.name.trim() || !edit.content.trim()} onClick={() => void post("/skills", edit).then((ok) => ok && setEdit(null))}>
                  제안하기
                </button>
                <button className="btn min-h-10 text-xs" onClick={() => setEdit(null)}>
                  취소
                </button>
              </div>
            </div>
          )}
          <ul className="divide-y divide-border/70">
            {data?.skills.length === 0 && <li className="px-3 py-4 text-center text-xs text-muted">공유 스킬이 없습니다. 새로 쓰거나 아래에서 내 스킬을 가져오세요.</li>}
            {data?.skills.map((s) => (
              <li key={s.name} className="list-none">
                <SkillRow s={s} repo={repo} runner={runner} onEdit={() => void startEdit(s)} post={post} />
                <div className="flex flex-wrap items-center gap-2 px-3 pb-2 text-[11px] text-muted">
                  <span>{usesOf(s.name) ? `이 PC에서 ${usesOf(s.name)!.uses}번 씀 · 마지막 ${when(usesOf(s.name)!.lastAt)}` : "이 PC에서 쓴 기록 없음"}</span>
                  {s.current !== null && otherRoots.length > 0 && (
                    <span className="ml-auto flex items-center gap-1">
                      <select className="input h-7 max-w-44 text-[11px]" value={shareTo[s.name] ?? ""} onChange={(e) => setShareTo({ ...shareTo, [s.name]: e.target.value })}>
                        <option value="">다른 프로젝트로 보내기</option>
                        {otherRoots.map((r) => (
                          <option key={r} value={r}>
                            {r.split(/[\\/]/).pop()}
                          </option>
                        ))}
                      </select>
                      <button className="btn h-7 text-[11px]" disabled={!shareTo[s.name]} onClick={() => void post("/skills/share", { from: repo, to: shareTo[s.name], name: s.name }).then((ok) => ok && setShareTo({ ...shareTo, [s.name]: "" }))}>
                        보내기
                      </button>
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
          <div className="border-t border-border px-3 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted">반복된 막힘과 난제 사전에서 스킬로 만들 만한 것을 찾습니다.</span>
              <button className="btn ml-auto min-h-9 text-xs" disabled={suggesting || !repo} onClick={() => (setSuggesting(true), void runnerFetch<{ drafts: Draft[] }>(settings, "/skills/suggest", { method: "POST", body: JSON.stringify({ cwd: repo }) }).then((r) => setDrafts(r.drafts)).catch((e: Error) => setErr(e.message)).finally(() => setSuggesting(false)))}>
                {suggesting ? "찾는 중…" : "스킬 후보 찾기"}
              </button>
            </div>
            {drafts?.length === 0 && <p className="mt-2 text-xs text-muted">지금은 후보가 없습니다.</p>}
            {drafts?.map((d) => (
              <div key={d.name} className="mt-2 flex items-baseline gap-2 rounded border border-border/70 px-2 py-1.5 text-xs">
                <span className="font-mono">{d.name}</span>
                <span className="min-w-0 flex-1 text-muted">{d.why}</span>
                <button className="btn min-h-8 text-xs" onClick={() => setEdit({ name: d.name, description: d.description, content: d.content, note: `후보: ${d.why}` })}>
                  다듬어 제안
                </button>
              </div>
            ))}
          </div>
          {usage && usage.used.filter((u) => !data?.skills.some((s) => s.name === u.name)).length > 0 && (
            <details className="border-t border-border px-3 py-2.5">
              <summary className="cursor-pointer text-xs text-muted">이 PC에서 자주 쓴 스킬 (공유 목록 밖)</summary>
              <ul className="mt-2 space-y-0.5 text-[11px]">
                {usage.used
                  .filter((u) => !data?.skills.some((s) => s.name === u.name))
                  .slice(0, 15)
                  .map((u) => (
                    <li key={u.name} className="flex gap-2">
                      <span className="font-mono">{u.name}</span>
                      <span className="text-muted">{u.uses}번 · {u.projects.join(", ")}</span>
                    </li>
                  ))}
              </ul>
            </details>
          )}
          {data && (data.personal.length > 0 || data.unregistered.length > 0) && (
            <details className="border-t border-border px-3 py-2.5">
              <summary className="cursor-pointer text-xs text-muted">가져올 수 있는 스킬 {data.personal.length + data.unregistered.length}개</summary>
              <ul className="mt-2 space-y-1">
                {data.unregistered.map((n) => (
                  <li key={`u-${n}`} className="flex items-center gap-2 text-xs">
                    <span className="font-mono">{n}</span>
                    <span className="min-w-0 flex-1 truncate text-muted">이 프로젝트 .claude/skills에 있지만 공유 목록에 없음</span>
                    <button className="btn min-h-9 text-xs" onClick={() => void post("/skills/adopt", { name: n })}>
                      공유 목록에 올리기
                    </button>
                  </li>
                ))}
                {data.personal
                  .filter((p) => !data.skills.some((s) => s.name === p.name))
                  .map((p) => (
                    <li key={`p-${p.name}`} className="flex items-center gap-2 text-xs">
                      <span className="font-mono">{p.name}</span>
                      <span className="min-w-0 flex-1 truncate text-muted">{p.description}</span>
                      <button className="btn min-h-9 text-xs" onClick={() => void post("/skills/import", { name: p.name })}>
                        팀에 제안
                      </button>
                    </li>
                  ))}
              </ul>
            </details>
          )}
          {data && data.log.length > 0 && (
            <details className="border-t border-border px-3 py-2.5">
              <summary className="cursor-pointer text-xs text-muted">변경 기록</summary>
              <ul className="mt-2 space-y-0.5 text-[11px]">
                {data.log.map((l, i) => (
                  <li key={i} className="flex gap-2">
                    <span className="text-muted">{when(l.at)}</span>
                    <span className="font-mono">
                      {l.skill} v{l.v}
                    </span>
                    <span>{EVENT[l.event]}</span>
                    <span className="text-muted">{l.by}</span>
                    {l.note && <span className="min-w-0 truncate text-muted">· {l.note}</span>}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  );
}

function SkillRow({ s, repo, runner, onEdit, post }: { s: SharedSkill; repo: string; runner: RunnerApi; onEdit: () => void; post: (route: string, body: Record<string, unknown>) => Promise<boolean> }) {
  const [diff, setDiff] = useState<{ v: number; rows: Row[] } | null>(null);
  const [reason, setReason] = useState("");
  const pending = s.versions.filter((v) => v.state === "proposed");

  async function showDiff(v: number) {
    if (diff?.v === v) return setDiff(null);
    const r = await runnerFetch<{ rows: Row[] }>(runner.settings, `/skills/${s.name}/diff?cwd=${encodeURIComponent(repo)}&to=${v}`);
    setDiff({ v, rows: r.rows });
  }

  return (
    <div className="space-y-1.5 px-3 py-2.5">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="font-mono text-sm">{s.name}</span>
        {s.current ? <span className="text-[11px] text-ok">v{s.current} {s.installed ? "설치됨" : "설치 안 됨"}</span> : <span className="text-[11px] text-warn">승인 전</span>}
        {pending.length > 0 && <span className="text-[11px] text-warn">승인 기다림 {pending.length}</span>}
        <span className="ml-auto flex gap-2">
          <button className="btn min-h-9 text-xs" onClick={onEdit}>
            고치기
          </button>
          {s.current && (
            <button className="btn min-h-9 text-xs" title="이 PC의 ~/.claude/skills에 복사(다른 내용이 있으면 .bak으로 남김)" onClick={() => void post(`/skills/${s.name}/export`, {})}>
              내 스킬로 받기
            </button>
          )}
        </span>
      </div>
      <p className="text-xs text-muted">{s.description}</p>
      <ul className="space-y-1">
        {[...s.versions].reverse().slice(0, 6).map((v) => (
          <li key={v.v} className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className={`font-mono ${STATE[v.state]}`}>v{v.v}</span>
              <span>
                {v.by}
                {v.byKind === "ai" ? " (AI)" : ""}
              </span>
              <span className="text-[11px] text-muted">{when(v.at)}</span>
              {v.note && <span className="min-w-0 flex-1 truncate text-muted">{v.note}</span>}
              {v.decidedBy && <span className="text-[11px] text-muted">{v.state === "approved" ? "승인" : "거절"} {v.decidedBy}</span>}
              <button className="text-[11px] text-accent underline" onClick={() => void showDiff(v.v)}>
                {diff?.v === v.v ? "접기" : "바뀐 것"}
              </button>
            </div>
            {v.state === "proposed" && (
              <div className="flex flex-wrap gap-2 pl-6">
                <button className="btn btn-primary min-h-9 text-xs" onClick={() => void post(`/skills/${s.name}/v/${v.v}/approve`, {})}>
                  승인하고 설치
                </button>
                <input className="input min-h-9 min-w-0 flex-1 text-xs" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="거절 이유" />
                <button className="btn btn-danger min-h-9 text-xs" onClick={() => void post(`/skills/${s.name}/v/${v.v}/reject`, { note: reason })}>
                  거절
                </button>
              </div>
            )}
            {diff?.v === v.v && (
              <pre className="max-h-72 overflow-auto rounded border border-border bg-background p-2 text-[11px] leading-5">
                {diff.rows.map((r, i) => (
                  <div key={i} className={r.t === "+" ? "bg-ok/10 text-ok" : r.t === "-" ? "bg-danger/10 text-danger" : "text-foreground/70"}>
                    {r.t === " " ? "  " : `${r.t} `}
                    {r.text}
                  </div>
                ))}
              </pre>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
