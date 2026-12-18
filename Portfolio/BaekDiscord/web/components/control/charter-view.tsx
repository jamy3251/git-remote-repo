"use client";

import { useEffect, useRef, useState } from "react";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { RepoPicker, useGuest, useRepos, when } from "./repo-picker";
import { AgendaForm, type Draft } from "./agenda-view";

interface Fixed {
  id: string;
  text: string;
  owner: string | null;
  where: string | null;
  setAt?: string | null;
  source?: string | null;
}
interface Charter {
  theme: string;
  fixed: Fixed[];
  stack: Array<{ name: string; want: string; instead: string[] }>;
  folders: Array<{ role: string; path: string }>;
  not: string[];
}
interface Split {
  id: string;
  state: "empty" | "quiet" | "moving" | "crowded" | "nowhere";
  moves: Array<{ who: string; commits: number }>;
  suggest: { who: string; why: string } | null;
}
interface Data {
  charter: Charter | null;
  people: string[];
  split: Split[];
  history: Array<{ at: number; by: string; what: string; why: string; agenda: string | null }>;
}
interface Finding {
  level: "bad" | "warn" | "ok";
  name: string;
  text: string;
  file: string | null;
}
interface AlignRecord {
  id: string;
  at: number;
  what: string;
  who: string;
  text: string;
  result: { verdict: "off" | "ask"; questions: string[] };
  answer: { kind: "fix" | "agenda" | "ok"; note: string; by: string } | null;
}

const SPLIT: Record<Split["state"], { text: string; cls: string }> = {
  empty: { text: "맡은 사람 없음", cls: "border-warn/60 text-warn" },
  quiet: { text: "14일째 조용함", cls: "border-border text-muted" },
  moving: { text: "진행 중", cls: "border-ok/60 text-ok" },
  crowded: { text: "여러 사람이 고치는 중", cls: "border-warn/60 text-warn" },
  nowhere: { text: "위치를 안 적음", cls: "border-border text-muted" },
};
const ANSWER = { fix: "고치기로 함", agenda: "안건으로 올림", ok: "괜찮다고 함" };
const EMPTY: Charter = { theme: "", fixed: [], stack: [], folders: [], not: [] };

/** One text line per entry is quicker to edit than a field per cell. */
const toLines = (c: Charter) => ({
  stack: c.stack.map((s) => `${s.name}: ${s.want}${s.instead.length ? ` / 쓰지 않기: ${s.instead.join(", ")}` : ""}`).join("\n"),
  folders: c.folders.map((f) => `${f.role}: ${f.path}`).join("\n"),
  not: c.not.join("\n"),
});
const split2 = (l: string): [string, string] => {
  const i = l.indexOf(":");
  return i < 0 ? [l.trim(), ""] : [l.slice(0, i).trim(), l.slice(i + 1).trim()];
};
const rows = (t: string) => t.split("\n").map((x) => x.trim()).filter(Boolean);
export function parseStack(t: string): Charter["stack"] {
  return rows(t).map((l) => {
    const [head, ban] = l.split(/\s*\/\s*쓰지 않기\s*:\s*/);
    const [name, want] = split2(head);
    return { name, want, instead: (ban ?? "").split(",").map((x) => x.trim()).filter(Boolean) };
  });
}

/** 기획 기준: what the team fixed, who carries which item, and work that strayed from it waiting for an answer. */
export function CharterView({ runner }: { runner: RunnerApi }) {
  const { settings, status, info } = runner;
  const { folders } = useRepos(runner);
  const guest = useGuest();
  const [repo, setRepo] = useState("");
  const cwd = repo || folders[0] || "";
  const [data, setData] = useState<Data | null>(null);
  const [records, setRecords] = useState<AlignRecord[]>([]);
  const [stack, setStack] = useState<Finding[] | null>(null);
  const [edit, setEdit] = useState<{ c: Charter; t: ReturnType<typeof toLines>; why: string } | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [plan, setPlan] = useState("");
  const [planText, setPlanText] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (status !== "open" || info?.demo || !cwd) return;
    let stale = false;
    const q = `cwd=${encodeURIComponent(cwd)}`;
    void Promise.all([runnerFetch<Data>(settings, `/charter?${q}`), runnerFetch<{ records: AlignRecord[] }>(settings, `/align?${q}`)])
      .then(([d, a]) => {
        if (stale) return;
        setData(d);
        setRecords(a.records);
        setErr(null);
      })
      .catch((e: Error) => !stale && setErr(e.message));
    return () => {
      stale = true;
    };
  }, [status, info?.demo, settings, cwd, tick]);

  async function act<T>(path: string, body: unknown, method = "POST"): Promise<T | null> {
    setBusy(true);
    setErr(null);
    setNote(null);
    try {
      const r = await runnerFetch<T>(settings, path, { method, body: JSON.stringify({ root: cwd, ...(body as object) }) });
      setTick((n) => n + 1);
      return r;
    } catch (e) {
      setErr((e as Error).message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  const c = data?.charter ?? null;
  const open = records.filter((r) => !r.answer);
  const start = (x: Charter) => setEdit({ c: JSON.parse(JSON.stringify(x)) as Charter, t: toLines(x), why: "" });
  async function draftNow() {
    const r = await act<{ charter: Charter; from: string[] }>("/charter/suggest", {});
    if (r) {
      start(r.charter);
      setNote(`README와 커밋을 읽고 만든 초안입니다(읽은 것: ${r.from.join(", ")}). 맞지 않는 줄은 고치거나 지운 뒤 저장하세요. 저장하기 전에는 누구에게도 보이지 않습니다`);
    }
  }
  // No charter yet: start the draft without waiting for a click, once per project.
  const tried = useRef(new Set<string>());
  useEffect(() => {
    if (!data || data.charter || guest || !cwd || tried.current.has(cwd)) return;
    tried.current.add(cwd);
    void draftNow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, guest, cwd]);

  async function save() {
    if (!edit) return;
    const charter = { ...edit.c, fixed: edit.c.fixed.filter((f) => f.text.trim()), stack: parseStack(edit.t.stack), folders: rows(edit.t.folders).map((l) => ({ role: split2(l)[0], path: split2(l)[1] })), not: rows(edit.t.not) };
    const r = await act<{ changes: string[] }>("/charter", { charter, why: edit.why }, "PUT");
    if (r) {
      setEdit(null);
      setNote(r.changes.length ? `저장했습니다. 바뀐 것 ${r.changes.length}개. .devhub를 커밋하면 팀에 전해집니다` : "바뀐 것이 없습니다");
    }
  }
  async function answer(r: AlignRecord, kind: "fix" | "agenda" | "ok") {
    const x = await act<{ sent: boolean; instruction: string | null; draft: Draft | null }>(`/align/${r.id}/answer`, { kind, note: notes[r.id] ?? "" });
    if (!x) return;
    if (kind === "agenda") setDraft(x.draft ?? { title: "", why: r.text, options: [{ label: "", pros: [], cons: [] }, { label: "", pros: [], cons: [] }], recommended: null });
    else if (kind === "fix" && x.sent) setNote("그 세션에 고치라고 보냈습니다");
    else if (kind === "fix" && x.instruction) {
      await navigator.clipboard.writeText(x.instruction).catch(() => undefined);
      setNote("그 세션은 이미 끝났습니다. 지시문을 복사했으니 새 작업에 붙여 넣으세요");
    } else setNote("답을 남겼습니다");
  }

  return (
    <div className="space-y-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <RepoPicker id="charter-repo" value={cwd} onChange={setRepo} folders={folders} />
        {c && !edit && !guest && (
          <button className="btn min-h-10 text-xs" onClick={() => start(c)}>
            기준 고치기
          </button>
        )}
      </div>

      {data && !c && !edit && (
        <div className="space-y-2 rounded border border-border p-3">
          <p>
            아직 정한 기준이 없습니다. {busy && !guest ? "README와 커밋을 읽고 초안을 만드는 중입니다. 다 되면 바로 아래에 고칠 수 있게 펼쳐집니다." : "대주제 한 줄과 확정한 기획을 적으면, 이 PC에서 시작하는 모든 AI가 그 글을 먼저 읽고 벗어나는 일은 사람에게 묻습니다."}
          </p>
          {!guest && (
            <div className="flex flex-wrap gap-2">
              <button className="btn min-h-10" disabled={busy} onClick={() => start(EMPTY)}>
                빈 칸부터 직접 쓰기
              </button>
              <button
                className="btn min-h-10"
                disabled={busy}
                onClick={() => void draftNow()}
              >
                {busy ? "초안 만드는 중…" : "초안 다시 만들기"}
              </button>
            </div>
          )}
        </div>
      )}

      {draft && <AgendaForm runner={runner} cwd={cwd} people={data?.people ?? []} draft={draft} onDone={(ok) => { setDraft(null); if (ok) setNote("안건을 올렸습니다. 안건과 투표에서 볼 수 있습니다"); }} />}

      {open.length > 0 && (
        <div className="space-y-2">
          <h3 className="font-medium">답을 기다리는 점검 {open.length}개</h3>
          {open.map((r) => (
            <div key={r.id} className={`space-y-2 rounded border p-3 ${r.result.verdict === "off" ? "border-danger/60" : "border-warn/60"}`}>
              <div className="flex flex-wrap items-center gap-2">
                <span className={`text-xs ${r.result.verdict === "off" ? "text-danger" : "text-warn"}`}>{r.result.verdict === "off" ? "기준과 다름" : "물을 것 있음"}</span>
                <span className="min-w-0 flex-1 truncate">{r.what}</span>
                <span className="text-xs text-muted">
                  {r.who} · {when(r.at)}
                </span>
              </div>
              <p className="whitespace-pre-wrap break-words text-xs text-muted">{r.text}</p>
              {!guest && <input className="input min-h-10 w-full" aria-label="답에 덧붙일 말" placeholder="덧붙일 말 (괜찮다고 할 때는 이유)" value={notes[r.id] ?? ""} onChange={(e) => setNotes({ ...notes, [r.id]: e.target.value })} />}
              <div className={guest ? "hidden" : "flex flex-wrap gap-2"}>
                <button className="btn min-h-10 text-xs" disabled={busy} onClick={() => void answer(r, "fix")}>
                  기준에 맞게 고치기
                </button>
                <button className="btn min-h-10 text-xs" disabled={busy} onClick={() => void answer(r, "agenda")}>
                  기준을 바꿀지 안건으로
                </button>
                <button className="btn min-h-10 text-xs" disabled={busy || !(notes[r.id] ?? "").trim()} onClick={() => void answer(r, "ok")}>
                  이대로 괜찮음
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {c && !edit && (
        <>
          <div className="rounded border border-border p-3">
            <div className="text-xs text-muted">대주제</div>
            <p className="text-base font-medium">{c.theme}</p>
          </div>
          <div className="rounded border border-border">
            <h3 className="border-b border-border p-3 font-medium">확정 기획과 맡은 사람</h3>
            {c.fixed.length === 0 && <p className="p-3 text-muted">적은 항목이 없습니다</p>}
            {c.fixed.map((f) => {
              const s = data?.split.find((x) => x.id === f.id);
              return (
                <div key={f.id} className="space-y-1 border-b border-border p-3 last:border-0">
                  <div className="flex flex-wrap items-baseline gap-2">
                    <span className="font-mono text-xs text-muted">{f.id}</span>
                    <span className="min-w-0 flex-1 break-words">{f.text}</span>
                    {s && <span className={`badge ${SPLIT[s.state].cls}`}>{SPLIT[s.state].text}</span>}
                  </div>
                  <p className="text-xs text-muted">
                    {[f.owner && `맡음 ${f.owner}`, f.where, s?.moves.length && `최근 14일 ${s.moves.map((m) => `${m.who} ${m.commits}번`).join(", ")}`].filter(Boolean).join(" · ") || "맡은 사람과 위치를 적으면 움직임이 보입니다"}
                  </p>
                  {s?.suggest && !guest && (
                    <p className="text-xs">
                      추천: {s.suggest.who} ({s.suggest.why}){" "}
                      <button className="underline" disabled={busy} onClick={() => { start({ ...c, fixed: c.fixed.map((x) => (x.id === f.id ? { ...x, owner: s.suggest!.who } : x)) }); setEdit((e) => e && { ...e, why: `${f.id}을 ${s.suggest!.who}에게 맡김` }); }}>
                        이대로 맡기기
                      </button>
                    </p>
                  )}
                </div>
              );
            })}
          </div>
          <div className="grid gap-3 lg:grid-cols-2">
            <div className="space-y-2 rounded border border-border p-3">
              <div className="flex items-center gap-2">
                <h3 className="font-medium">기술 스택 공지</h3>
                <button className={guest ? "hidden" : "btn ml-auto min-h-9 text-xs"} disabled={busy || !c.stack.length} onClick={() => { setErr(null); runnerFetch<{ findings: Finding[] }>(settings, `/charter/stack?cwd=${encodeURIComponent(cwd)}`).then((r) => setStack(r.findings)).catch((e: Error) => setErr(e.message)); }}>
                  이 PC와 비교
                </button>
              </div>
              {c.stack.map((s) => (
                <p key={s.name} className="text-xs">
                  <span className="font-medium">{s.name}</span> {s.want}
                  {s.instead.length > 0 && <span className="text-muted"> · 쓰지 않기: {s.instead.join(", ")}</span>}
                </p>
              ))}
              {stack?.map((f, i) => (
                <p key={i} className={`text-xs ${f.level === "bad" ? "text-danger" : f.level === "warn" ? "text-warn" : "text-ok"}`}>
                  {f.level === "ok" ? "맞음" : f.level === "bad" ? "다름" : "확인"} · {f.name}: {f.text}
                  {f.file && ` (${f.file})`}
                </p>
              ))}
            </div>
            <div className="space-y-2 rounded border border-border p-3">
              <h3 className="font-medium">폴더 약속과 하지 않기</h3>
              {c.folders.map((f) => (
                <p key={f.role} className="text-xs">
                  {f.role}: <span className="font-mono">{f.path}</span>
                </p>
              ))}
              {c.not.map((n) => (
                <p key={n} className="text-xs">
                  하지 않기: {n}
                </p>
              ))}
            </div>
          </div>
          <div className="space-y-2 rounded border border-border p-3">
            <h3 className="font-medium">하려는 일 점검</h3>
            <textarea className="input min-h-20 w-full" aria-label="하려는 일" placeholder="하려는 일을 적으면 기준과 맞는지 봅니다" value={plan} onChange={(e) => setPlan(e.target.value)} />
            <button className="btn min-h-10 text-xs" disabled={busy || !plan.trim()} onClick={async () => { const r = await act<{ text: string }>("/align", { text: plan }); if (r) setPlanText(r.text); }}>
              점검하기
            </button>
            {planText && <p className="whitespace-pre-wrap break-words text-xs">{planText}</p>}
          </div>
          {(data?.history.length ?? 0) > 0 && (
            <details className="rounded border border-border p-3">
              <summary className="cursor-pointer font-medium">바뀐 기록 {data!.history.length}개</summary>
              {data!.history.map((h) => (
                <div key={`${h.at}${h.by}`} className="mt-2 text-xs">
                  <p className="text-muted">
                    {when(h.at)} · {h.by} · {h.why}
                  </p>
                  <p className="whitespace-pre-wrap break-words">{h.what}</p>
                </div>
              ))}
            </details>
          )}
          {records.some((r) => r.answer) && (
            <details className="rounded border border-border p-3">
              <summary className="cursor-pointer font-medium">답한 점검</summary>
              {records.filter((r) => r.answer).slice(0, 30).map((r) => (
                <p key={r.id} className="mt-2 text-xs">
                  {when(r.at)} · {r.what} · {ANSWER[r.answer!.kind]} ({r.answer!.by}){r.answer!.note && `: ${r.answer!.note}`}
                </p>
              ))}
            </details>
          )}
        </>
      )}

      {edit && (
        <div className="space-y-3 rounded border border-accent/60 p-3">
          <label className="block space-y-1">
            <span className="text-xs text-muted">대주제 (한 줄)</span>
            <input className="input min-h-10 w-full" value={edit.c.theme} onChange={(e) => setEdit({ ...edit, c: { ...edit.c, theme: e.target.value } })} />
          </label>
          <div className="space-y-2">
            <span className="text-xs text-muted">확정 기획 (무엇 / 맡은 사람 / 위치)</span>
            {edit.c.fixed.map((f, i) => {
              const set = (p: Partial<Fixed>) => setEdit({ ...edit, c: { ...edit.c, fixed: edit.c.fixed.map((x, j) => (j === i ? { ...x, ...p } : x)) } });
              return (
                <div key={i} className="flex flex-wrap gap-2">
                  <input className="input min-h-10 min-w-52 flex-[3]" aria-label={`${f.id || "새 항목"} 내용`} value={f.text} onChange={(e) => set({ text: e.target.value })} />
                  <input className="input min-h-10 min-w-24 flex-1" aria-label="맡은 사람" list="charter-people" placeholder="맡은 사람" value={f.owner ?? ""} onChange={(e) => set({ owner: e.target.value })} />
                  <input className="input min-h-10 min-w-32 flex-1 font-mono text-xs" aria-label="위치" placeholder="폴더" value={f.where ?? ""} onChange={(e) => set({ where: e.target.value })} />
                  <button className="btn min-h-10 text-xs" onClick={() => setEdit({ ...edit, c: { ...edit.c, fixed: edit.c.fixed.filter((_, j) => j !== i) } })}>
                    빼기
                  </button>
                </div>
              );
            })}
            <datalist id="charter-people">{data?.people.map((p) => <option key={p} value={p} />)}</datalist>
            <button className="btn min-h-10 text-xs" onClick={() => setEdit({ ...edit, c: { ...edit.c, fixed: [...edit.c.fixed, { id: "", text: "", owner: null, where: null }] } })}>
              항목 더하기
            </button>
          </div>
          {(
            [
              ["stack", "기술 스택 (한 줄에 하나)", "node: >=20\nreact: 19 / 쓰지 않기: vue"],
              ["folders", "폴더 약속 (역할: 폴더)", "컴포넌트: web/components\nAPI: server/api"],
              ["not", "하지 않기 (한 줄에 하나)", "카드번호를 저장하지 않는다"],
            ] as const
          ).map(([k, label, ph]) => (
            <label key={k} className="block space-y-1">
              <span className="text-xs text-muted">{label}</span>
              <textarea className="input min-h-20 w-full font-mono text-xs" placeholder={ph} value={edit.t[k]} onChange={(e) => setEdit({ ...edit, t: { ...edit.t, [k]: e.target.value } })} />
            </label>
          ))}
          {c && (
            <label className="block space-y-1">
              <span className="text-xs text-muted">바꾸는 이유 (기록에 남습니다)</span>
              <input className="input min-h-10 w-full" value={edit.why} onChange={(e) => setEdit({ ...edit, why: e.target.value })} />
            </label>
          )}
          <div className="flex gap-2">
            <button className="btn btn-primary min-h-10" disabled={busy || !edit.c.theme.trim() || (!!c && !edit.why.trim())} onClick={() => void save()}>
              저장
            </button>
            <button className="btn min-h-10" onClick={() => setEdit(null)}>
              그만두기
            </button>
          </div>
        </div>
      )}
      {note && <p className="text-xs text-ok">{note}</p>}
      {err && <p className="text-xs text-danger">{err}</p>}
    </div>
  );
}
