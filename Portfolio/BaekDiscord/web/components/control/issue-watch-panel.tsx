"use client";

import { useEffect, useState } from "react";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { fmtTime } from "./labels";

interface Watch {
  id: string;
  cwd: string;
  label: string;
  preset: string;
  lastScanAt: number | null;
  error: string | null;
}
interface Item {
  key: string;
  number: number;
  title: string;
  url: string;
  prompt: string;
  status: "waiting" | "started" | "dismissed";
  at: number;
}
type State = { watches: Watch[]; items: Item[] };

const PRESETS: Array<[string, string]> = [
  ["claude-print", "Claude (1회)"],
  ["codex-write", "Codex (1회)"],
];

/**
 * GitHub issues with a label wait here for a yes (runner/src/issuewatch.ts). Nothing starts on an issue
 * by itself: whoever opens an issue writes the instruction, so a person reads it first.
 */
export function IssueWatchPanel({ runner }: { runner: RunnerApi }) {
  const { settings, status, info } = runner;
  const open = status === "open" && info?.demo !== true;
  const [st, setSt] = useState<State>({ watches: [], items: [] });
  const [tick, setTick] = useState(0);
  const [cwd, setCwd] = useState("");
  const [label, setLabel] = useState("devhub");
  const [preset, setPreset] = useState("claude-print");
  const [shown, setShown] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let stale = false;
    runnerFetch<State>(settings, "/issue-watch")
      .then((r) => !stale && setSt(r))
      .catch((e: Error) => !stale && setError(e.message));
    return () => {
      stale = true;
    };
  }, [open, settings, tick]);

  if (!open) return <p className="text-sm text-muted">러너에 연결하면 볼 수 있습니다.</p>;

  async function call(path: string, body: unknown = {}) {
    setBusy(true);
    setError(null);
    try {
      setSt(await runnerFetch<State>(settings, path, { method: "POST", body: JSON.stringify(body) }));
      setTick((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const waiting = st.items.filter((i) => i.status === "waiting");
  const done = st.items.filter((i) => i.status !== "waiting").slice(0, 8);

  return (
    <div className="space-y-3 text-sm">
      <p className="text-xs text-muted">라벨이 붙은 GitHub 이슈를 10분마다 확인해 여기 올립니다. 이슈를 쓴 사람이 곧 지시를 쓴 사람이라, 읽어 보고 시작을 눌러야만 세션이 돕니다. gh CLI 로그인이 필요합니다.</p>
      {waiting.length > 0 && (
        <ul className="space-y-1.5">
          {waiting.map((i) => (
            <li key={i.key} className="space-y-1 rounded border border-warn/50 px-2 py-1.5 text-xs">
              <div className="flex items-baseline gap-2">
                <a className="font-medium underline-offset-2 hover:underline" href={i.url} target="_blank" rel="noreferrer">
                  #{i.number}
                </a>
                <span className="min-w-0 flex-1 truncate">{i.title}</span>
                <span className="shrink-0 text-muted">{fmtTime(i.at)}</span>
              </div>
              {shown === i.key && <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded bg-surface-2 p-2 text-[11px]">{i.prompt}</pre>}
              <div className="flex gap-1.5">
                <button className="btn min-h-8 text-xs" onClick={() => setShown(shown === i.key ? null : i.key)}>
                  {shown === i.key ? "지시 접기" : "지시 보기"}
                </button>
                <button className="btn btn-primary min-h-8 text-xs" disabled={busy} onClick={() => void call(`/issue-watch/items/${i.key}/approve`)}>
                  시작
                </button>
                <button className="btn ml-auto min-h-8 text-xs" disabled={busy} onClick={() => void call(`/issue-watch/items/${i.key}/dismiss`)}>
                  넘기기
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {st.watches.length > 0 && (
        <ul className="space-y-1">
          {st.watches.map((w) => (
            <li key={w.id} className="flex flex-wrap items-center gap-2 rounded border border-border px-2 py-1.5 text-xs">
              <span className="truncate font-mono">{w.cwd}</span>
              <span className="badge">{w.label}</span>
              <span className="text-muted">{w.lastScanAt ? `확인 ${fmtTime(w.lastScanAt)}` : "아직 확인 안 함"}</span>
              {w.error && <span className="text-danger">{w.error}</span>}
              <button className="btn ml-auto min-h-8 text-xs" disabled={busy} onClick={() => void call(`/issue-watch/watches/${w.id}/remove`)}>
                그만 보기
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        <input className="input min-h-10 min-w-0 flex-1" placeholder="저장소 폴더 (예: D:\Projects\shop)" value={cwd} onChange={(e) => setCwd(e.target.value)} />
        <input className="input min-h-10 w-28" placeholder="라벨" value={label} maxLength={40} onChange={(e) => setLabel(e.target.value)} />
        <select className="input min-h-10 w-auto" value={preset} onChange={(e) => setPreset(e.target.value)}>
          {PRESETS.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
        <button className="btn btn-primary min-h-10 text-xs" disabled={busy || !cwd.trim()} onClick={() => void call("/issue-watch", { cwd: cwd.trim(), label: label.trim() || "devhub", preset })}>
          지켜보기
        </button>
        {st.watches.length > 0 && (
          <button className="btn min-h-10 text-xs" disabled={busy} onClick={() => void call("/issue-watch/scan")}>
            지금 확인
          </button>
        )}
      </div>
      {done.length > 0 && (
        <ul className="space-y-0.5 text-[11px] text-muted">
          {done.map((i) => (
            <li key={i.key}>
              #{i.number} {i.title} · {i.status === "started" ? "시작함" : "넘김"}
            </li>
          ))}
        </ul>
      )}
      {error && <p className="text-xs text-danger">{error}</p>}
    </div>
  );
}
