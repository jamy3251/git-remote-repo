"use client";

import { useEffect, useMemo, useState } from "react";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";

/** Shapes of runner/src/kmap.ts (kept here until they move into the protocol). */
type NodeKind = "doc" | "decision" | "person" | "folder" | "concept";
interface MapNode {
  id: string;
  kind: NodeKind;
  label: string;
  ref?: string;
  weight: number;
  at?: number;
}
interface MapEdge {
  a: string;
  b: string;
  kind: "links" | "mentions" | "wrote" | "decided" | "shares";
  w: number;
}
interface MapCluster {
  id: string;
  label: string;
  nodes: string[];
  expert: string | null;
  size: number;
}
interface MapGap {
  kind: "undocumented" | "stale";
  folder?: string;
  doc?: string;
  text: string;
}
interface KnowledgeMap {
  root: string;
  at: number;
  nodes: MapNode[];
  edges: MapEdge[];
  clusters: MapCluster[];
  gaps: MapGap[];
}

const W = 800;
const H = 600;
const KIND: Record<NodeKind, string> = { doc: "문서", decision: "결정", person: "사람", folder: "코드", concept: "개념" };

/** Kind by shape first (colour only helps): circle doc, diamond decision, square folder, ring person, small dot concept. */
function Mark({ kind, x, y, on }: { kind: NodeKind; x: number; y: number; on: boolean }) {
  const cls = on ? "fill-foreground stroke-foreground" : "fill-muted stroke-muted";
  if (kind === "decision") return <path d={`M${x} ${y - 5}L${x + 5} ${y}L${x} ${y + 5}L${x - 5} ${y}Z`} className={cls} />;
  if (kind === "folder") return <rect x={x - 4} y={y - 4} width={8} height={8} className={cls} />;
  if (kind === "person") return <circle cx={x} cy={y} r={4.5} className={`fill-transparent ${on ? "stroke-foreground" : "stroke-muted"}`} strokeWidth={1.5} />;
  if (kind === "concept") return <circle cx={x} cy={y} r={2} className={cls} />;
  return <circle cx={x} cy={y} r={4} className={cls} />;
}

/**
 * 지식 지도: documents, decisions, people, code folders and concepts of the project, grouped.
 * The drawing is a sketch for finding your way; the lists beside it are what to read.
 */
export function KmapView({ runner, cwd }: { runner: RunnerApi; cwd: string }) {
  const { settings } = runner;
  const [map, setMap] = useState<KnowledgeMap | null>(null);
  const [pos, setPos] = useState<Record<string, { x: number; y: number }>>({});
  const [pick, setPick] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!cwd) return;
    let stale = false;
    void runnerFetch<{ map: KnowledgeMap; layout: Record<string, { x: number; y: number }> }>(settings, `/knowledge/map?cwd=${encodeURIComponent(cwd)}${tick ? "&fresh=1" : ""}`)
      .then((r) => {
        if (stale) return;
        setMap(r.map);
        setPos(r.layout);
        setErr(null);
      })
      .catch((e: Error) => !stale && setErr(e.message))
      .finally(() => !stale && setLoading(false));
    return () => {
      stale = true;
    };
  }, [settings, cwd, tick]);

  const byId = useMemo(() => new Map((map?.nodes ?? []).map((n) => [n.id, n])), [map]);
  const cluster = map?.clusters.find((c) => c.id === pick) ?? null;
  const inPick = useMemo(() => new Set(cluster?.nodes ?? []), [cluster]);
  // Labels only for the heaviest few, so the sketch stays readable.
  const labelled = useMemo(() => {
    const pool = (cluster ? cluster.nodes.map((id) => byId.get(id)!) : (map?.nodes ?? []).filter((n) => n.kind !== "concept")).filter(Boolean);
    return new Set(pool.sort((a, b) => b.weight - a.weight).slice(0, cluster ? 14 : 18).map((n) => n.id));
  }, [cluster, byId, map]);

  if (!cwd) return <p className="card px-3 py-6 text-center text-sm text-muted">프로젝트 폴더를 고르세요.</p>;
  const count = (k: NodeKind) => map?.nodes.filter((n) => n.kind === k).length ?? 0;

  return (
    <div className="space-y-3">
      <section className="card">
        <header className="flex flex-wrap items-baseline gap-2 border-b border-border px-3 py-2.5">
          <h3 className="text-sm font-medium">지식 지도</h3>
          <span className="text-xs text-muted">{map ? `문서 ${count("doc")} · 결정 ${count("decision")} · 사람 ${count("person")} · 코드 ${count("folder")} · 개념 ${count("concept")} · 묶음 ${map.clusters.length}` : "불러오는 중…"}</span>
          <button
            className="btn ml-auto min-h-8 text-xs"
            disabled={loading}
            onClick={() => {
              setLoading(true);
              setTick((n) => n + 1);
            }}
          >
            {loading ? "다시 엮는 중…" : "다시 엮기"}
          </button>
        </header>
        {err && <p className="px-3 pt-2 text-xs text-danger">{err}</p>}
        {map && (
          <div className="grid gap-3 p-3 lg:grid-cols-[minmax(0,1fr)_260px]">
            <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full rounded border border-border/70 bg-surface-2/40" role="img" aria-label="지식 지도 그림">
              {map.edges.map((e, i) => {
                const a = pos[e.a];
                const b = pos[e.b];
                if (!a || !b) return null;
                const on = !cluster || (inPick.has(e.a) && inPick.has(e.b));
                return <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} className="stroke-muted" strokeWidth={e.kind === "links" ? 1.2 : 0.6} strokeDasharray={e.kind === "mentions" ? "3 3" : undefined} opacity={on ? 0.55 : 0.12} />;
              })}
              {map.nodes.map((n) => {
                const p = pos[n.id];
                if (!p) return null;
                const on = !cluster || inPick.has(n.id);
                return (
                  <g key={n.id} opacity={on ? 1 : 0.25}>
                    <title>{`${KIND[n.kind]} · ${n.label}`}</title>
                    <Mark kind={n.kind} x={p.x} y={p.y} on={on} />
                    {labelled.has(n.id) && (
                      <text x={p.x + 7} y={p.y + 3} className="fill-foreground text-[11px]">
                        {n.label.length > 22 ? `${n.label.slice(0, 21)}…` : n.label}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
            <div className="space-y-1">
              <p className="text-[11px] leading-5 text-muted">● 문서 ◆ 결정 ■ 코드 ○ 사람 · 개념. 점선은 문서가 코드 폴더를 말하는 것.</p>
              <ul className="divide-y divide-border/70 rounded border border-border/70">
                {map.clusters.length === 0 && <li className="px-2 py-2 text-xs text-muted">아직 묶을 만큼 이어진 것이 없습니다.</li>}
                {map.clusters.map((c) => (
                  <li key={c.id}>
                    <button className={`flex w-full items-baseline gap-2 px-2 py-1.5 text-left text-[13px] hover:bg-surface-2 ${pick === c.id ? "bg-surface-2" : ""}`} onClick={() => setPick(pick === c.id ? null : c.id)}>
                      <span className="font-medium">{c.label}</span>
                      <span className="text-xs text-muted">{c.size}개</span>
                      {c.expert && <span className="ml-auto truncate text-[11px] text-muted">{c.expert}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </section>

      {cluster && (
        <section className="card px-3 py-3">
          <h3 className="text-sm font-medium">
            {cluster.label} <span className="text-muted">묶음</span>
            {cluster.expert && <span className="ml-2 text-xs font-normal text-muted">잘 아는 사람 {cluster.expert}</span>}
          </h3>
          <ul className="mt-2 grid gap-x-4 gap-y-1 text-[13px] sm:grid-cols-2">
            {cluster.nodes
              .map((id) => byId.get(id)!)
              .filter(Boolean)
              .sort((a, b) => a.kind.localeCompare(b.kind) || b.weight - a.weight)
              .map((n) => (
                <li key={n.id} className="flex items-baseline gap-2">
                  <span className="w-8 shrink-0 text-[11px] text-muted">{KIND[n.kind]}</span>
                  <span className={n.ref ? "font-mono text-xs" : ""}>{n.ref && n.kind !== "decision" ? n.ref : n.label}</span>
                </li>
              ))}
          </ul>
        </section>
      )}

      {map && map.gaps.length > 0 && (
        <section className="card px-3 py-3">
          <h3 className="text-sm font-medium">빈 곳</h3>
          <ul className="mt-2 space-y-1">
            {map.gaps.map((g, i) => (
              <li key={i} className="text-[13px] leading-5">
                <span className="mr-1.5 rounded border border-warn/60 px-1 text-[10px] text-warn">{g.kind === "stale" ? "낡을 수 있는 문서" : "문서 없는 코드"}</span>
                {g.text}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
