"use client";

import { useEffect, useState } from "react";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { RepoPicker, useRepos, when } from "./repo-picker";

type Kind = "person" | "agenda" | "trouble" | "question" | "stale-doc" | "undocumented";
type State = "queued" | "running" | "done" | "failed" | "dropped";
interface Settings {
  on: boolean;
  dailyMax: number;
  weekMaxPct: number;
  windowMaxPct: number;
  localOnly: boolean;
  guide?: string;
  useExpiring?: boolean;
}
interface Job {
  id: string;
  kind: Kind;
  title: string;
  state: State;
  at: number;
  by: string;
  engine: "local" | "cloud" | null;
  endedAt: number | null;
  error: string | null;
  repeat?: "once" | "daily" | "weekly";
  write?: boolean;
  session?: string | null;
  model?: string | null;
}
interface Desk {
  settings: Settings;
  gate: { ok: boolean; why: string };
  jobs: Job[];
}

const KIND: Record<Kind, string> = { person: "직접 적은 일", agenda: "안건 근거", trouble: "안 풀린 문제", question: "남은 질문", "stale-doc": "낡을 수 있는 문서", undocumented: "문서 없는 코드" };
const STATE: Record<State, { label: string; cls: string }> = {
  queued: { label: "기다림", cls: "text-muted" },
  running: { label: "하는 중", cls: "text-accent" },
  done: { label: "끝", cls: "text-ok" },
  failed: { label: "실패", cls: "text-danger" },
  dropped: { label: "뺌", cls: "text-muted" },
};

function Num({ label, unit, value, onSave, disabled }: { label: string; unit: string; value: number; onSave: (n: number) => void; disabled: boolean }) {
  return (
    <label className="flex items-center gap-1.5 text-xs text-muted">
      {label}
      <input
        key={value}
        className="input min-h-9 w-16 text-sm"
        type="number"
        min={1}
        defaultValue={value}
        disabled={disabled}
        onBlur={(e) => {
          const n = Number(e.target.value);
          if (Number.isFinite(n) && n > 0 && n !== value) onSave(n);
        }}
      />
      {unit}
    </label>
  );
}

/** 보조 업무: research the project is missing, done with spare tokens or this PC's model. Read-only; notes stay on this PC. */
export function SideworkView({ runner }: { runner: RunnerApi }) {
  const { settings, status, info } = runner;
  const { folders } = useRepos(runner);
  const [repo, setRepo] = useState("");
  const cwd = repo || folders[0] || "";
  const [desk, setDesk] = useState<Desk | null>(null);
  const [text, setText] = useState("");
  const [repeat, setRepeat] = useState<"once" | "daily" | "weekly">("once");
  const [write, setWrite] = useState(false);
  const [guide, setGuide] = useState<string | null>(null);
  const [note, setNote] = useState<{ id: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const working = desk?.jobs.some((j) => j.state === "running") ?? false;

  useEffect(() => {
    if (status !== "open" || info?.demo) return;
    let stale = false;
    const load = () =>
      runnerFetch<Desk>(settings, `/sidework${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ""}`)
        .then((d) => !stale && setDesk(d))
        .catch((e: Error) => !stale && setErr(e.message));
    void load();
    const t = setInterval(() => void load(), working ? 5_000 : 30_000);
    return () => {
      stale = true;
      clearInterval(t);
    };
  }, [status, info?.demo, settings, cwd, tick, working]);

  async function post(path: string, body: unknown = {}) {
    setBusy(true);
    setErr(null);
    try {
      await runnerFetch(settings, path, { method: "POST", body: JSON.stringify(body) });
      setTick((n) => n + 1);
      return true;
    } catch (e) {
      setErr((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function open(id: string) {
    if (note?.id === id) return setNote(null);
    try {
      const r = await runnerFetch<{ note: string | null }>(settings, `/sidework/jobs/${id}`);
      setNote({ id, text: r.note ?? "노트가 없습니다" });
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  if (info?.demo) return <p className="card px-3 py-6 text-center text-sm text-muted">데모에서는 보조 업무를 쓸 수 없습니다.</p>;
  if (status !== "open") return <p className="card px-3 py-6 text-center text-sm text-muted">러너에 연결되면 표시됩니다</p>;

  const s = desk?.settings;
  const jobs = desk?.jobs.filter((j) => j.state !== "dropped") ?? [];

  return (
    <div className="space-y-3">
      {s && desk && (
        <section className="card space-y-2.5 px-3 py-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={s.on} disabled={busy} onChange={(e) => void post("/sidework/settings", { on: e.target.checked })} />
              토큰이 남을 때 스스로 조사
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={s.localOnly} disabled={busy} onChange={(e) => void post("/sidework/settings", { localOnly: e.target.checked })} />이 PC 모델만
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={s.useExpiring !== false} disabled={busy} onChange={(e) => void post("/sidework/settings", { useExpiring: e.target.checked })} />곧 초기화될 토큰은 두 배까지
            </label>
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            <Num label="하루" unit="개까지" value={s.dailyMax} disabled={busy} onSave={(n) => void post("/sidework/settings", { dailyMax: n })} />
            <Num label="주간 사용" unit="% 아래일 때" value={s.weekMaxPct} disabled={busy} onSave={(n) => void post("/sidework/settings", { weekMaxPct: n })} />
            <Num label="5시간 사용" unit="% 아래일 때" value={s.windowMaxPct} disabled={busy} onSave={(n) => void post("/sidework/settings", { windowMaxPct: n })} />
          </div>
          <p className={`text-xs ${desk.gate.ok ? "text-ok" : "text-muted"}`}>지금: {desk.gate.why}</p>
          <label className="block">
            <span className="label">보조 업무 방향 (모든 일에 붙음)</span>
            <textarea
              className="input min-h-16 text-sm"
              value={guide ?? s.guide ?? ""}
              maxLength={1000}
              placeholder="예: 보안과 결제 쪽 위주로, 시험이 없는 곳부터. 새 라이브러리는 제안만."
              onChange={(e) => setGuide(e.target.value)}
            />
          </label>
          {guide !== null && guide !== (s.guide ?? "") && (
            <button className="btn min-h-9 text-xs" disabled={busy} onClick={() => void post("/sidework/settings", { guide }).then((ok) => ok && setGuide(null))}>
              방향 저장
            </button>
          )}
          <p className="text-xs leading-5 text-muted">조사는 파일을 바꾸지 않고 읽기만 하며 결과는 이 PC에 노트로 남습니다. 「고쳐도 됨」으로 적은 일만 따로 떼어 낸 작업 폴더에서 고치고, 사람이 동의해야 적용됩니다. 모델은 일의 종류와 남은 토큰을 보고 고릅니다.</p>
        </section>
      )}

      <section className="card space-y-2 px-3 py-3">
        <RepoPicker id="sidework-repo" value={cwd} onChange={setRepo} folders={folders} />
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void post("/sidework/jobs", { root: cwd, text, repeat, write }).then((ok) => ok && (setText(""), setWrite(false), setRepeat("once")));
          }}
        >
          <input className="input min-h-10 min-w-0 flex-1 basis-full text-sm" aria-label="시킬 일" value={text} placeholder="시킬 일 (예: 결제 실패 때 주문이 어떻게 되는지, 매일 의존성 보안 공지 확인)" onChange={(e) => setText(e.target.value)} />
          <select className="input min-h-10 w-auto text-xs" aria-label="반복" value={repeat} onChange={(e) => setRepeat(e.target.value as typeof repeat)}>
            <option value="once">한 번</option>
            <option value="daily">매일</option>
            <option value="weekly">매주</option>
          </select>
          <label className="flex min-h-10 items-center gap-1.5 text-xs">
            <input type="checkbox" checked={write} onChange={(e) => setWrite(e.target.checked)} />
            고쳐도 됨
          </label>
          <button className="btn min-h-10 text-xs" disabled={busy || !cwd || !text.trim()}>
            적어 두기
          </button>
          <button type="button" className="btn min-h-10 text-xs" disabled={busy || !cwd} onClick={() => void post("/sidework/jobs", { root: cwd, find: true })}>
            빈 곳에서 찾기
          </button>
        </form>
        {err && (
          <p role="alert" className="text-xs text-danger">
            {err}
          </p>
        )}
      </section>

      <section className="card">
        <ul className="divide-y divide-border/70">
          {jobs.map((j) => (
            <li key={j.id} className="px-3 py-2">
              <div className="flex flex-wrap items-center gap-2 text-[13px]">
                <span className={`w-12 shrink-0 text-xs ${STATE[j.state].cls}`}>{STATE[j.state].label}</span>
                <span className="min-w-0 flex-1 break-words">{j.title}</span>
                {j.state === "done" && (
                  <button className="btn min-h-8 text-xs" aria-expanded={note?.id === j.id} onClick={() => void open(j.id)}>
                    {note?.id === j.id ? "접기" : "노트 보기"}
                  </button>
                )}
                {(j.state === "queued" || j.state === "failed") && (
                  <button className="btn min-h-8 text-xs" disabled={busy || working} onClick={() => void post(`/sidework/jobs/${j.id}/run`)}>
                    지금 하기
                  </button>
                )}
                {j.state !== "running" && (
                  <button className="btn min-h-8 text-xs" disabled={busy} onClick={() => void post(`/sidework/jobs/${j.id}/drop`)}>
                    빼기
                  </button>
                )}
              </div>
              <p className="mt-0.5 text-[11px] text-muted">
                {KIND[j.kind]} · {j.by} · {when(j.endedAt ?? j.at)}
                {j.engine ? ` · ${j.engine === "local" ? "이 PC 모델" : "남는 토큰"}` : ""}
                {j.model ? ` · ${j.model}` : ""}
                {j.repeat && j.repeat !== "once" ? ` · ${j.repeat === "daily" ? "매일" : "매주"} 반복` : ""}
                {j.write ? " · 고쳐도 됨(작업 폴더 따로)" : ""}
                {j.session ? ` · 세션 ${j.session}` : ""}
                {j.error ? ` · ${j.error}` : ""}
              </p>
              {note?.id === j.id && <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap rounded border border-border bg-surface-2 p-2.5 text-xs leading-5">{note.text}</pre>}
            </li>
          ))}
        </ul>
        {desk && !jobs.length && <p className="px-3 py-4 text-xs text-muted">기다리는 일이 없습니다. 직접 적거나 빈 곳에서 찾아 보세요.</p>}
      </section>
    </div>
  );
}
