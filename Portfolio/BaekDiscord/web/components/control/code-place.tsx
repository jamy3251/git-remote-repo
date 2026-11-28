"use client";

import { useEffect, useState } from "react";
import type { CodePlace } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { shortPath } from "./labels";

/** One answer per folder for a minute: many cards show the same folder. */
const cache = new Map<string, { at: number; place: CodePlace }>();
const TTL = 60_000;

export function useCodePlace(runner: RunnerApi, cwd: string | null | undefined, delayMs = 0): [CodePlace | null, (p: CodePlace) => void] {
  const { settings, status } = runner;
  const [place, setPlace] = useState<CodePlace | null>(null);
  const live = status === "open" && runner.info?.demo !== true;
  const key = cwd?.trim() ?? "";
  useEffect(() => {
    if (!live || !key) return;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < TTL) {
      const t = setTimeout(() => setPlace(hit.place), 0);
      return () => clearTimeout(t);
    }
    let stale = false;
    // Typing a folder by hand: wait until it settles.
    const t = setTimeout(() => {
      runnerFetch<{ place: CodePlace }>(settings, `/where?cwd=${encodeURIComponent(key)}`)
        .then((r) => {
          cache.set(key, { at: Date.now(), place: r.place });
          if (!stale) setPlace(r.place);
        })
        .catch(() => !stale && setPlace(null));
    }, delayMs);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [live, key, settings, delayMs]);
  const update = (p: CodePlace) => {
    cache.set(key, { at: Date.now(), place: p });
    setPlace(p);
  };
  return [key ? place : null, update];
}

/** A short line next to a folder: where the code really is, when it is somewhere else. */
export function CodePlaceLine({ place, className = "" }: { place: CodePlace | null | undefined; className?: string }) {
  if (!place || (!place.differs && !place.memo)) return null;
  const elsewhere = place.differs && place.code !== place.work;
  return (
    <p className={`text-[11px] ${className}`} title={[place.why, place.memo ? `메모: ${place.memo}` : ""].filter(Boolean).join("\n")}>
      {elsewhere && (
        <>
          <span className="text-muted">실제 코드 </span>
          <span className="font-mono">{shortPath(place.code, 40)}</span>
          {place.confirmed && <span className="text-ok"> · 확인됨</span>}
        </>
      )}
      {!elsewhere && place.candidates.length > 0 && <span className="text-warn">이 폴더에는 코드가 없습니다 · 코드 {place.candidates.length}곳</span>}
      {place.memo && <span className="text-muted">{elsewhere || place.candidates.length ? " · " : ""}메모: {place.memo}</span>}
    </p>
  );
}

/**
 * Under the folder picker: where the code is, why it looks that way, and a way to switch to it,
 * confirm it, or leave a memo the next sessions in this folder are told.
 */
export function CodePlaceHint({ runner, cwd, onUseFolder }: { runner: RunnerApi; cwd: string; onUseFolder: (dir: string) => void }) {
  const [place, setPlace] = useCodePlace(runner, cwd, 400);
  const [editing, setEditing] = useState(false);
  const [memo, setMemo] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!place) return null;
  const elsewhere = place.differs && place.code !== place.work;
  if (!place.differs && !place.memo && !editing)
    return (
      <button type="button" className="justify-self-start text-[11px] text-muted underline" onClick={() => (setMemo(""), setEditing(true))}>
        이 폴더에 위치 메모 남기기
      </button>
    );

  async function save(body: { code?: string | null; memo?: string }) {
    setBusy(true);
    setErr(null);
    try {
      const r = await runnerFetch<{ place: CodePlace }>(runner.settings, "/where", { method: "PUT", body: JSON.stringify({ cwd: place!.work, code: body.code ?? (place!.confirmed ? place!.code : null), memo: body.memo ?? place!.memo ?? "" }) });
      setPlace(r.place);
      setEditing(false);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`rounded border px-2.5 py-2 text-xs ${place.differs ? "border-warn/50 bg-warn/5" : "border-border"}`}>
      {elsewhere && (
        <p>
          실제 코드는 <span className="font-mono">{shortPath(place.code, 48)}</span>에 있습니다.
          <span className="text-muted"> {place.why}</span>
        </p>
      )}
      {!elsewhere && place.differs && <p>{place.why}</p>}
      {place.repo && <p className="mt-0.5 text-[11px] text-muted">git 저장소: {shortPath(place.repo, 48)}</p>}
      {place.memo && !editing && (
        <p className="mt-1">
          <span className="text-muted">메모{place.memoBy ? `(${place.memoBy})` : ""}:</span> {place.memo}
        </p>
      )}
      <div className="mt-1.5 flex flex-wrap gap-2">
        {elsewhere && (
          <button type="button" className="btn min-h-9 text-xs" onClick={() => onUseFolder(place.code)}>
            그 폴더에서 시작
          </button>
        )}
        {elsewhere && !place.confirmed && (
          <button type="button" className="btn min-h-9 text-xs" disabled={busy} onClick={() => void save({ code: place.code })}>
            맞음, 기억하기
          </button>
        )}
        {place.candidates.map((c) => (
          <button key={c} type="button" className="btn min-h-9 font-mono text-[11px]" onClick={() => onUseFolder(c)} title={c}>
            {shortPath(c, 28)}
          </button>
        ))}
        {!editing && (
          <button type="button" className="btn min-h-9 text-xs" onClick={() => (setMemo(place.memo ?? ""), setEditing(true))}>
            {place.memo ? "메모 고치기" : "메모 남기기"}
          </button>
        )}
      </div>
      {editing && (
        <div className="mt-1.5 flex flex-wrap gap-2">
          <input className="input min-h-9 min-w-0 flex-1 text-xs" value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="예: 앱 코드는 app/, 서버는 server/ 아래. 루트에서는 문서만 고침" aria-label="위치 메모" />
          <button type="button" className="btn btn-primary min-h-9 text-xs" disabled={busy} onClick={() => void save({ memo })}>
            저장
          </button>
          <button type="button" className="btn min-h-9 text-xs" onClick={() => setEditing(false)}>
            취소
          </button>
        </div>
      )}
      <p className="mt-1 text-[11px] text-muted">이 폴더에서 시작하는 세션은 이 위치와 메모를 지시 앞에 받습니다.</p>
      {err && <p className="mt-1 text-danger">{err}</p>}
    </div>
  );
}
