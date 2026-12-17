"use client";

import { useEffect, useState } from "react";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { DocCheck } from "./doc-check";
import { RepoPicker, useRepos, when } from "./repo-picker";

interface Item {
  key: string;
  title: string;
  ref: string | null;
  visibility: "private" | "team" | "people";
  reason: string;
  moved: { by: string; at: number } | null;
  at: number;
  ageDays: number;
  stale: boolean;
  fixed: string[];
  duplicates: Array<{ key: string; title: string; why: string }>;
}
interface Shelf {
  id: string;
  name: string;
  about: string;
  empty: string;
  items: Item[];
}
interface View {
  shelves: Shelf[];
  fixed: Array<{ id: string; text: string; items: number }>;
  hints: string[];
  total: number;
}

const VISIBILITY = { private: "나만", team: "팀", people: "사람 지정" } as const;
const PAGE = 30;

/** 지식 서가: everything the project has written on seven fixed shelves, why each thing is where it is, and what is missing. */
export function ShelvesView({ runner }: { runner: RunnerApi }) {
  const { settings, status, info } = runner;
  const { folders } = useRepos(runner);
  const [repo, setRepo] = useState("");
  const cwd = repo || folders[0] || "";
  const [view, setView] = useState<{ cwd: string; v: View } | null>(null);
  const [shelf, setShelf] = useState("plan");
  const [fixed, setFixed] = useState("");
  const [query, setQuery] = useState("");
  const [check, setCheck] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [limit, setLimit] = useState(PAGE);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (status !== "open" || info?.demo || !cwd) return;
    let stale = false;
    runnerFetch<View>(settings, `/shelves?cwd=${encodeURIComponent(cwd)}`)
      .then((v) => {
        if (stale) return;
        setView({ cwd, v });
        setPicked([]);
        setErr(null);
      })
      .catch((e: Error) => !stale && setErr(e.message));
    return () => {
      stale = true;
    };
  }, [status, info?.demo, settings, cwd]);

  async function act(path: string, body: Record<string, unknown>) {
    setBusy(true);
    try {
      const r = await runnerFetch<View & { file?: string }>(settings, path, { method: "POST", body: JSON.stringify({ root: cwd, ...body }) });
      if (r.file) setNote(`${r.file}에 목차를 썼습니다. 커밋하면 팀원과 AI가 같이 봅니다.`);
      else {
        setView({ cwd, v: r });
        setPicked([]);
        setNote(null);
      }
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (info?.demo) return <p className="card px-3 py-6 text-center text-sm text-muted">데모에서는 서가를 쓸 수 없습니다.</p>;
  if (status !== "open") return <p className="card px-3 py-6 text-center text-sm text-muted">러너에 연결되면 표시됩니다</p>;

  const v = view?.cwd === cwd ? view.v : null;
  const q = query.trim().toLowerCase();
  const filtering = Boolean(q || fixed || check);
  const fits = (i: Item) => (!q || `${i.title} ${i.ref ?? ""}`.toLowerCase().includes(q)) && (!fixed || i.fixed.includes(fixed)) && (!check || i.stale || i.duplicates.length > 0);
  const current = v?.shelves.find((s) => s.id === shelf) ?? null;
  // A filter looks through every shelf: what you search for may be on the wrong one.
  const rows = !v ? [] : filtering ? v.shelves.flatMap((s) => s.items.filter(fits).map((i) => ({ i, on: s.name }))) : (current?.items ?? []).map((i) => ({ i, on: "" }));

  return (
    <div className="space-y-3">
      <section className="card space-y-2 px-3 py-3">
        <RepoPicker id="shelves-repo" value={cwd} onChange={setRepo} folders={folders} />
        <div className="flex flex-wrap items-center gap-2">
          <input className="input min-h-9 min-w-0 flex-1 text-sm" value={query} placeholder="제목이나 경로로 찾기" onChange={(e) => setQuery(e.target.value)} />
          <label className="flex min-h-9 items-center gap-1.5 text-xs text-muted">
            <input type="checkbox" checked={check} onChange={(e) => setCheck(e.target.checked)} />
            오래됐거나 겹치는 것만
          </label>
          <button className="btn min-h-9 text-xs" disabled={busy || !v} onClick={() => void act("/shelves/index", {})}>
            목차 파일 만들기
          </button>
        </div>
        {note && <p className="text-xs text-warn">{note}</p>}
        {err && <p className="text-xs text-danger">{err}</p>}
        {!v && !err && cwd && <p className="text-xs text-muted">정리하는 중</p>}
      </section>

      {v && v.fixed.length > 0 && (
        <section className="card">
          <header className="border-b border-border px-3 py-2.5">
            <h3 className="text-sm font-medium">확정 기획과 이어진 글</h3>
            <p className="mt-0.5 text-xs text-muted">글 속에 F1처럼 번호를 적으면 이어집니다. 누르면 그 글만 봅니다.</p>
          </header>
          <ul>
            {v.fixed.map((f) => (
              <li key={f.id}>
                <button className={`flex min-h-10 w-full items-baseline gap-2 px-3 py-2 text-left text-[13px] ${fixed === f.id ? "bg-surface-2" : ""}`} aria-pressed={fixed === f.id} onClick={() => setFixed(fixed === f.id ? "" : f.id)}>
                  <span className="font-mono text-xs">{f.id}</span>
                  <span className="min-w-0 flex-1 break-words">{f.text}</span>
                  <span className={`shrink-0 text-xs ${f.items ? "text-muted" : "text-warn"}`}>{f.items ? `${f.items}개` : "글 없음"}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {v && (
        <section className="card">
          <div className="flex flex-wrap gap-1 border-b border-border px-2 py-2">
            {v.shelves.map((s) => (
              <button
                key={s.id}
                className={`min-h-9 rounded px-2.5 text-xs ${!filtering && shelf === s.id ? "bg-surface-2 font-medium" : "text-muted"}`}
                aria-pressed={!filtering && shelf === s.id}
                onClick={() => {
                  setShelf(s.id);
                  setQuery("");
                  setFixed("");
                  setCheck(false);
                  setLimit(PAGE);
                }}
              >
                {s.name} {s.items.length}
              </button>
            ))}
          </div>
          <p className="px-3 pt-2 text-xs text-muted">{filtering ? `전체 서가에서 ${rows.length}개` : current?.about}</p>
          {picked.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 px-3 pt-2 text-xs">
              <span>{picked.length}개를</span>
              <select className="input min-h-9 text-xs" aria-label="옮길 서가" value="" disabled={busy} onChange={(e) => e.target.value && void act("/shelves/move", { keys: picked, shelf: e.target.value })}>
                <option value="">옮길 서가 고르기</option>
                {v.shelves.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
                <option value="auto">규칙대로 되돌리기</option>
              </select>
              <button className="text-muted underline" onClick={() => setPicked([])}>
                고른 것 풀기
              </button>
            </div>
          )}
          {rows.length === 0 && <p className="px-3 py-4 text-[13px] text-muted">{filtering ? "맞는 글이 없습니다" : current?.empty}</p>}
          <ul className="divide-y divide-border pt-1">
            {rows.slice(0, limit).map(({ i, on }) => (
              <li key={i.key}>
                <label className="flex cursor-pointer gap-2.5 px-3 py-2">
                  <input type="checkbox" className="mt-1" checked={picked.includes(i.key)} onChange={(e) => setPicked(e.target.checked ? [...picked, i.key] : picked.filter((k) => k !== i.key))} />
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-[13px]">
                      {i.title}
                      {i.fixed.length > 0 && <span className="ml-2 font-mono text-[11px] text-muted">{i.fixed.join(" ")}</span>}
                    </span>
                    <span className="block break-all text-xs text-muted">
                      {on && `${on} · `}
                      {i.ref ?? `자료실 · ${VISIBILITY[i.visibility]}`} · {i.reason}
                      {i.at > 0 && ` · ${when(i.at)}`}
                    </span>
                    {i.stale && <span className="block text-xs text-warn">{i.ageDays}일 동안 안 바뀌었습니다. 아직 맞는지 확인하세요.</span>}
                    {i.duplicates.map((d) => (
                      <span key={d.key} className="block break-words text-xs text-warn">
                        {d.why}: {d.title} {d.key.startsWith("file:") && `(${d.key.slice(5)})`}
                      </span>
                    ))}
                  </span>
                </label>
              </li>
            ))}
          </ul>
          {rows.length > limit && (
            <button className="min-h-10 w-full border-t border-border text-xs text-muted" onClick={() => setLimit(limit + PAGE)}>
              {rows.length - limit}개 더 보기
            </button>
          )}
        </section>
      )}

      {v && v.hints.length > 0 && (
        <section className="card px-3 py-2.5">
          <h3 className="text-sm font-medium">비어 있는 곳</h3>
          <ul className="mt-1 space-y-1 text-xs leading-5 text-muted">
            {v.hints.map((h) => (
              <li key={h}>{h}</li>
            ))}
          </ul>
        </section>
      )}
      <DocCheck settings={settings} cwd={cwd} />
    </div>
  );
}
