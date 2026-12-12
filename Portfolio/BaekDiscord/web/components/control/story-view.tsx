"use client";

import { useEffect, useMemo, useState } from "react";
import type { StoryNode, StoryReport } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { RepoPicker, useRepos } from "./repo-picker";
import { Markdown } from "./knowledge-view";

const KIND_LABEL: Record<StoryNode["kind"], string> = { root: "", field: "분야", project: "프로젝트", module: "폴더", file: "파일" };
const HOW: Record<string, string> = { reviewed: "검토", coauthored: "함께 커밋", handoff: "이어받음", "same-module": "같은 폴더" };
const day = (t: number | null) => (t ? new Date(t).toISOString().slice(0, 10) : "-");
const num = (n: number) => n.toLocaleString("ko-KR");
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);

/**
 * 프로젝트 이야기와 기여 나무: the history of one project (or all known ones) as a tree of 관련 분야 →
 * (project →) folder → file, each node showing all the lines changed there and the chosen person's
 * part; chapters of what happened; who worked with whom. The written story is one model call.
 */
export function StoryView({ runner }: { runner: RunnerApi }) {
  const { settings, status, info } = runner;
  const { folders } = useRepos(runner);
  const [repo, setRepo] = useState("");
  const [scope, setScope] = useState<"project" | "all">("project");
  const [person, setPerson] = useState("");
  const [report, setReport] = useState<StoryReport | null>(null);
  const [written, setWritten] = useState<{ markdown: string; file: string | null } | null>(null);
  const [view, setView] = useState<"tree" | "list">("tree");
  const [sel, setSel] = useState<StoryNode | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const cwd = repo || folders[0] || "";

  useEffect(() => {
    if (status !== "open" || info?.demo || !cwd) return;
    let stale = false;
    const qs = new URLSearchParams({ cwd, scope, ...(person ? { person } : {}) });
    void runnerFetch<{ report: StoryReport }>(settings, `/story?${qs}`)
      .then((r) => {
        if (stale) return;
        setReport(r.report);
        setSel(r.report.tree);
        setWritten(null);
        setErr(null);
      })
      .catch((e: Error) => !stale && setErr(e.message));
    return () => {
      stale = true;
    };
  }, [settings, status, info?.demo, cwd, scope, person]);

  async function write() {
    setBusy("write");
    setErr(null);
    try {
      const r = await runnerFetch<{ report: StoryReport; markdown: string; file: string | null }>(settings, "/story/write", { method: "POST", body: JSON.stringify({ cwd, scope, person: person || undefined }) });
      setReport(r.report);
      setWritten({ markdown: r.markdown, file: r.file });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  function download() {
    if (!written) return;
    const url = URL.createObjectURL(new Blob([written.markdown], { type: "text/markdown;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `story-${report?.person ?? "me"}.md`;
    a.click();
    URL.revokeObjectURL(url);
  }

  if (info?.demo) return <p className="text-sm text-muted">데모에서는 이야기를 만들 수 없습니다.</p>;
  if (status !== "open") return <p className="text-sm text-muted">러너에 연결되면 표시됩니다</p>;

  const s = report?.summary;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex rounded-md border border-border p-0.5 text-xs" role="group" aria-label="범위">
          {(["project", "all"] as const).map((k) => (
            <button key={k} className={`rounded px-2.5 py-1.5 ${scope === k ? "bg-surface-2 text-foreground" : "text-muted"}`} onClick={() => setScope(k)}>
              {k === "project" ? "이 프로젝트" : "내 모든 프로젝트"}
            </button>
          ))}
        </div>
        <RepoPicker id="story-repo" value={cwd} onChange={setRepo} folders={folders} />
        {report && (
          <label className="text-xs text-muted">
            누구의 기여
            <select className="input mt-1 block min-h-9 text-xs" value={person || report.person} onChange={(e) => setPerson(e.target.value === report.aliases[0] ? "" : e.target.value)}>
              {[...new Set([report.person, ...report.people.filter((p) => p.kind === "person").map((p) => p.who)])].map((w) => (
                <option key={w} value={w}>
                  {w}
                </option>
              ))}
            </select>
          </label>
        )}
        <button className="btn btn-primary ml-auto min-h-9 text-xs" disabled={!report || busy !== null} onClick={() => void write()}>
          {busy === "write" ? "이야기 쓰는 중…" : written ? "다시 쓰기" : "이야기 쓰기"}
        </button>
      </div>
      {err && <p className="text-xs text-danger">{err}</p>}
      {!cwd && <p className="text-xs text-muted">위 칸에 프로젝트 폴더를 적거나 고르세요. git 기록이 있는 폴더면 그 폴더 아래만 셉니다.</p>}
      {cwd && !report && !err && <p className="text-xs text-muted">기록을 읽는 중…</p>}

      {report && s && (
        <>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Stat label="내 커밋" value={`${num(s.mineCommits)} / ${num(s.commits)}`} sub={s.withAi ? `AI와 함께 ${num(s.withAi)}` : undefined} />
            <Stat label="내가 바꾼 줄" value={num(s.mineLines)} sub={`${day(s.first)} ~ ${day(s.last)}`} />
            <Stat label="보고서·검토" value={`${s.reportsWritten} · ${s.reviewsGiven}`} sub="작성 · 남의 변경 검토" />
            <Stat label="확정한 결정" value={String(s.decisions)} sub="팀 기억에 남은 것" />
          </dl>
          {s.topFields.length > 0 && (
            <p className="text-xs leading-5 text-muted">
              주로 한 분야: {s.topFields.map((f) => `${f.field} ${f.share}%`).join(" · ")}
            </p>
          )}

          <section className="card">
            <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
              <h3 className="text-sm font-medium">기여 나무</h3>
              <span className="flex items-center gap-3 text-[11px] text-muted">
                <span className="flex items-center gap-1">
                  <span className="inline-block h-2 w-4 rounded-sm bg-border" />
                  전체 바꾼 줄
                </span>
                <span className="flex items-center gap-1">
                  <span className="inline-block h-2 w-4 rounded-sm bg-accent" />
                  {report.person}의 몫
                </span>
              </span>
              <button className="ml-auto text-[11px] text-accent underline" onClick={() => setView(view === "tree" ? "list" : "tree")}>
                {view === "tree" ? "표로 보기" : "나무로 보기"}
              </button>
            </header>
            {view === "tree" ? <Tree root={report.tree} selected={sel} onSelect={setSel} /> : <TreeTable root={report.tree} />}
          </section>

          {sel && <NodeDetail node={sel} person={report.person} />}

          <section className="card">
            <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
              <h3 className="text-sm font-medium">이야기</h3>
              <span className="text-[11px] text-muted">{report.storyBy === "brain" ? "AI가 커밋을 근거로 씀(없는 커밋 번호는 지움)" : "기록에서 바로 뽑은 요약. '이야기 쓰기'로 글로 다듬습니다"}</span>
              {written && (
                <button className="ml-auto text-[11px] text-accent underline" onClick={download}>
                  마크다운 내려받기
                </button>
              )}
            </header>
            <ol className="divide-y divide-border/70">
              {report.chapters.map((c) => (
                <li key={`${c.from}-${c.title}`} className="px-3 py-2.5">
                  <p className="text-[13px] font-medium">{c.title}</p>
                  <p className="mt-0.5 text-[11px] text-muted">
                    {day(c.from)} ~ {day(c.to)} · {c.fields.join(", ")}
                  </p>
                  <p className="mt-1.5 text-[13px] leading-6">{c.text}</p>
                </li>
              ))}
            </ol>
            {written?.file && <p className="border-t border-border px-3 py-2 text-[11px] text-muted">저장: {written.file}</p>}
          </section>

          {report.collabs.length > 0 && (
            <section className="card">
              <h3 className="border-b border-border px-3 py-2 text-sm font-medium">함께한 사람과 AI</h3>
              <ul className="grid gap-x-4 px-3 py-2 text-[13px] sm:grid-cols-2">
                {report.collabs.slice(0, 12).map((c) => (
                  <li key={`${c.how}-${c.a}-${c.b}`} className="flex items-baseline gap-2 py-1">
                    <span className="min-w-0 flex-1 truncate">
                      {c.a} · {c.b}
                    </span>
                    <span className="text-[11px] text-muted">
                      {HOW[c.how]} {c.count}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {written && (
            <details className="card px-3 py-2">
              <summary className="cursor-pointer text-xs text-muted">저장된 글 미리 보기</summary>
              <div className="mt-2 text-[13px]">
                <Markdown text={written.markdown} />
              </div>
            </details>
          )}
        </>
      )}
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="card px-3 py-2">
      <dt className="text-[11px] text-muted">{label}</dt>
      <dd className="mt-0.5 text-lg font-semibold tabular-nums">{value}</dd>
      {sub && <dd className="text-[11px] text-muted">{sub}</dd>}
    </div>
  );
}

const COL = 200;
const ROW = 30;
const BAR = 64;

type Placed = { node: StoryNode; depth: number; x: number; y: number; parent: Placed | null; open: boolean };

/** Node-link tree, root on the left. A node opens on click; each shows a bar: all lines, and the person's part. */
function Tree({ root, selected, onSelect }: { root: StoryNode; selected: StoryNode | null; onSelect: (n: StoryNode) => void }) {
  const [open, setOpen] = useState<Set<string>>(() => new Set([root.id]));
  const [hover, setHover] = useState<Placed | null>(null);
  const placed = useMemo(() => {
    const out: Placed[] = [];
    let row = 0;
    const walk = (n: StoryNode, depth: number, parent: Placed | null): Placed => {
      const p: Placed = { node: n, depth, x: depth * COL + 8, y: 0, parent, open: open.has(n.id) };
      out.push(p);
      const kids = p.open ? n.children : [];
      if (!kids.length) p.y = row++ * ROW + ROW / 2 + 4;
      else {
        const ys = kids.map((k) => walk(k, depth + 1, p).y);
        p.y = (ys[0] + ys[ys.length - 1]) / 2;
      }
      return p;
    };
    walk(root, 0, null);
    return { list: out, rows: row };
  }, [root, open]);
  const max = Math.max(1, ...root.children.map((c) => c.lines));
  const depth = Math.max(...placed.list.map((p) => p.depth));
  const width = (depth + 1) * COL + 40;
  const height = Math.max(placed.rows * ROW + 8, ROW + 8);
  const w = (lines: number, d: number) => (d === 0 ? BAR : Math.max(2, Math.round(BAR * Math.sqrt(lines / max))));

  return (
    <div className="relative overflow-x-auto" onMouseLeave={() => setHover(null)}>
      <svg width={width} height={height} role="img" aria-label="기여 나무: 분야, 폴더, 파일별 바꾼 줄과 내 몫">
        {placed.list
          .filter((p) => p.parent)
          .map((p) => {
            const a = p.parent!;
            const x1 = a.x + BAR + 6;
            const x2 = p.x - 4;
            return <path key={`l-${p.node.id}`} d={`M${x1},${a.y} C${(x1 + x2) / 2},${a.y} ${(x1 + x2) / 2},${p.y} ${x2},${p.y}`} fill="none" stroke="var(--border)" strokeWidth={1.5} />;
          })}
        {placed.list.map((p) => {
          const n = p.node;
          const bw = w(n.lines, p.depth);
          const mw = n.lines ? Math.max(n.mine.lines ? 2 : 0, Math.round((bw * n.mine.lines) / n.lines)) : 0;
          const has = n.children.length > 0;
          const isSel = selected?.id === n.id;
          return (
            <g
              key={n.id}
              transform={`translate(${p.x},${p.y})`}
              className="cursor-pointer"
              onClick={() => {
                onSelect(n);
                if (has) {
                  const next = new Set(open);
                  if (next.has(n.id)) next.delete(n.id);
                  else next.add(n.id);
                  setOpen(next);
                }
              }}
              onMouseEnter={() => setHover(p)}
            >
              <rect x={-4} y={-ROW / 2 + 2} width={COL - 8} height={ROW - 4} fill={isSel ? "var(--surface-2)" : "transparent"} rx={4} />
              <rect x={0} y={-9} width={bw} height={6} rx={2} fill="var(--border)" />
              {mw > 0 && <rect x={0} y={-9} width={mw} height={6} rx={2} fill="var(--accent)" />}
              <text x={0} y={9} fontSize={12} fill="var(--foreground)">
                {has ? (p.open ? "− " : "+ ") : ""}
                {n.label.length > 22 ? `${n.label.slice(0, 21)}…` : n.label}
              </text>
              <text x={bw + 6} y={-3} fontSize={10} fill="var(--muted)">
                {pct(n.mine.lines, n.lines)}%
              </text>
            </g>
          );
        })}
      </svg>
      {hover && (
        <div className="pointer-events-none absolute z-10 w-56 rounded-md border border-border bg-surface px-2.5 py-2 text-[11px] shadow-lg" style={{ left: Math.min(hover.x + 20, width - 230), top: hover.y + 14 }}>
          <p className="font-medium text-foreground">
            {KIND_LABEL[hover.node.kind] && <span className="text-muted">{KIND_LABEL[hover.node.kind]} </span>}
            {hover.node.label}
          </p>
          <p className="mt-1 text-muted">
            바꾼 줄 {num(hover.node.lines)} · 커밋 {num(hover.node.commits)}
          </p>
          <p className="text-muted">
            내 몫 {num(hover.node.mine.lines)}줄({pct(hover.node.mine.lines, hover.node.lines)}%) · 커밋 {hover.node.mine.commits}
            {hover.node.mine.withAi ? `, AI와 ${hover.node.mine.withAi}` : ""}
          </p>
          <p className="text-muted">
            {day(hover.node.first)} ~ {day(hover.node.last)}
          </p>
        </div>
      )}
    </div>
  );
}

function TreeTable({ root }: { root: StoryNode }) {
  const rows: Array<{ n: StoryNode; d: number }> = [];
  const walk = (n: StoryNode, d: number) => {
    if (d > 0) rows.push({ n, d });
    if (d < 3) n.children.forEach((c) => walk(c, d + 1));
  };
  walk(root, 0);
  return (
    <div className="max-h-[480px] overflow-auto">
      <table className="w-full min-w-[520px] text-xs">
        <thead className="sticky top-0 bg-surface text-muted">
          <tr className="border-b border-border">
            <th className="px-3 py-1.5 text-left font-normal">이름</th>
            <th className="px-2 text-right font-normal">바꾼 줄</th>
            <th className="px-2 text-right font-normal">커밋</th>
            <th className="px-2 text-right font-normal">내 몫</th>
            <th className="px-3 text-right font-normal">AI와 함께</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ n, d }) => (
            <tr key={n.id} className="border-b border-border/50">
              <td className="py-1 pr-2" style={{ paddingLeft: 12 + (d - 1) * 16 }}>
                <span className="text-muted">{KIND_LABEL[n.kind]} </span>
                {n.label}
              </td>
              <td className="px-2 text-right tabular-nums">{num(n.lines)}</td>
              <td className="px-2 text-right tabular-nums">{n.commits}</td>
              <td className="px-2 text-right tabular-nums">{pct(n.mine.lines, n.lines)}%</td>
              <td className="px-3 text-right tabular-nums">{n.mine.withAi}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function NodeDetail({ node, person }: { node: StoryNode; person: string }) {
  const top = Math.max(1, ...node.shares.map((s) => s.added + s.removed));
  return (
    <section className="card px-3 py-2.5">
      <p className="text-sm font-medium">
        {KIND_LABEL[node.kind] && <span className="text-xs text-muted">{KIND_LABEL[node.kind]} </span>}
        {node.label}
      </p>
      <p className="mt-0.5 text-[11px] text-muted">
        {day(node.first)} ~ {day(node.last)} · 바꾼 줄 {num(node.lines)} · 커밋 {num(node.commits)} · {person}의 몫 {pct(node.mine.lines, node.lines)}%
      </p>
      {node.shares.length > 0 && (
        <ul className="mt-2 space-y-1">
          {node.shares.map((s) => (
            <li key={s.who} className="flex items-center gap-2 text-xs">
              <span className="w-28 shrink-0 truncate">
                {s.who} <span className="text-muted">{s.kind === "ai" ? "AI" : ""}</span>
              </span>
              <span className="h-1.5 flex-1 rounded-sm bg-border">
                <span className="block h-1.5 rounded-sm bg-accent" style={{ width: `${Math.round(((s.added + s.removed) / top) * 100)}%` }} />
              </span>
              <span className="w-28 shrink-0 text-right tabular-nums text-muted">
                커밋 {s.commits} · +{num(s.added)} −{num(s.removed)}
              </span>
            </li>
          ))}
        </ul>
      )}
      {node.highlights.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-xs">
          {node.highlights.map((h) => (
            <li key={h.sha} className="flex gap-2">
              <code className="shrink-0 font-mono text-muted">{h.sha}</code>
              <span className="min-w-0 flex-1 truncate">{h.subject}</span>
              <span className="shrink-0 text-muted">{h.who}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
