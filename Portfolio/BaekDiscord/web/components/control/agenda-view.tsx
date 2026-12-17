"use client";

import { useEffect, useState } from "react";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { RepoPicker, useGuest, useRepos, when } from "./repo-picker";

export interface Draft {
  title: string;
  why: string;
  options: Array<{ label: string; pros?: string[]; cons?: string[] }>;
  recommended?: string | number | null;
  recommendedWhy?: string;
  about?: string | null;
  source?: { kind: string; ref: string | null };
}
interface Option {
  id: string;
  label: string;
  pros: string[];
  cons: string[];
  addedBy: string;
}
interface Vote {
  who: string;
  option: string;
  text: string;
  why: string;
  signed?: "ok" | "unknown" | "none";
}
interface Agenda {
  id: string;
  title: string;
  why: string;
  options: Option[];
  recommended: { option: string; why: string; by: string } | null;
  by: string;
  byKind: "person" | "ai";
  at: number;
  deadline: number | null;
  voters: string[];
  about: string | null;
  state: "open" | "closed" | "dropped";
  result: { option: string | null; text: string; by: string; at: number; why: string; charter: string | null } | null;
  says: Array<{ who: string; kind: "person" | "ai"; text: string; at: number }>;
  voted: string[];
  waiting: string[];
  myVote: Vote | null;
  votes: Vote[] | null;
  counts: Record<string, number> | null;
  tie: boolean | null;
}
type Act = <T>(path: string, body: unknown) => Promise<T | null>;
type Section = "fixed" | "stack" | "folders" | "not" | "none";
const SECTION: Array<[Section, string]> = [
  ["fixed", "확정 기획으로"],
  ["stack", "기술 스택으로"],
  ["folders", "폴더 약속으로"],
  ["not", "하지 않기로"],
  ["none", "기준에는 안 넣기"],
];
const rows = (t: string) =>
  t
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);

/** One agenda to write or correct before it goes up: options side by side, what each gains and costs. */
export function AgendaForm({ runner, cwd, people, draft, onDone }: { runner: RunnerApi; cwd: string; people: string[]; draft: Draft; onDone: (ok: boolean) => void }) {
  const [d, setD] = useState(() => ({ ...draft, options: draft.options.map((o) => ({ label: o.label, pros: (o.pros ?? []).join("\n"), cons: (o.cons ?? []).join("\n") })) }));
  const [rec, setRec] = useState<number | null>(typeof draft.recommended === "number" ? draft.recommended : null);
  const [days, setDays] = useState(3);
  const [voters, setVoters] = useState(people.join(", "));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function send() {
    setBusy(true);
    setErr(null);
    try {
      // The recommended mark follows its option even when empty ones are dropped.
      const kept = d.options.map((o, i) => ({ ...o, rec: i === rec })).filter((o) => o.label.trim());
      const r = kept.findIndex((o) => o.rec);
      await runnerFetch(runner.settings, "/agenda", {
        method: "POST",
        body: JSON.stringify({
          root: cwd,
          title: d.title,
          why: d.why,
          options: kept.map((o) => ({ label: o.label, pros: rows(o.pros), cons: rows(o.cons) })),
          recommended: r < 0 ? null : r,
          recommendedWhy: draft.recommendedWhy,
          about: draft.about,
          source: draft.source,
          voters: voters.split(",").map((v) => v.trim()).filter(Boolean),
          deadline: days ? Date.now() + days * 86_400_000 : null,
        }),
      });
      onDone(true);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3 rounded border border-accent/60 p-3 text-sm">
      <h3 className="font-medium">안건 올리기</h3>
      <input className="input min-h-10 w-full" aria-label="제목" placeholder="정할 것 (한 문장 질문)" value={d.title} onChange={(e) => setD({ ...d, title: e.target.value })} />
      <textarea className="input min-h-16 w-full" aria-label="이유" placeholder="왜 지금 정해야 하나" value={d.why} onChange={(e) => setD({ ...d, why: e.target.value })} />
      <div className="grid gap-2 lg:grid-cols-2">
        {d.options.map((o, i) => {
          const set = (p: Partial<typeof o>) => setD({ ...d, options: d.options.map((x, j) => (j === i ? { ...x, ...p } : x)) });
          return (
            <div key={i} className="space-y-2 rounded border border-border p-2">
              <input className="input min-h-10 w-full" aria-label={`선택지 ${i + 1}`} placeholder={`선택지 ${i + 1}`} value={o.label} onChange={(e) => set({ label: e.target.value })} />
              <textarea className="input min-h-14 w-full text-xs" aria-label="좋은 점" placeholder="좋은 점 (한 줄에 하나)" value={o.pros} onChange={(e) => set({ pros: e.target.value })} />
              <textarea className="input min-h-14 w-full text-xs" aria-label="걸리는 점" placeholder="걸리는 점 (한 줄에 하나)" value={o.cons} onChange={(e) => set({ cons: e.target.value })} />
              <label className="flex items-center gap-2 text-xs">
                <input type="checkbox" checked={rec === i} onChange={() => setRec(rec === i ? null : i)} /> 추천으로 표시
              </label>
            </div>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {d.options.length < 6 && (
          <button className="btn min-h-10 text-xs" onClick={() => setD({ ...d, options: [...d.options, { label: "", pros: "", cons: "" }] })}>
            선택지 더하기
          </button>
        )}
        <label className="flex items-center gap-2 text-xs">
          마감
          <select className="input min-h-10" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            <option value={1}>하루</option>
            <option value={3}>3일</option>
            <option value={7}>7일</option>
            <option value={0}>없음</option>
          </select>
        </label>
        <input className="input min-h-10 min-w-40 flex-1" aria-label="투표할 사람" placeholder="투표할 사람 (쉼표, 비우면 팀 전체)" value={voters} onChange={(e) => setVoters(e.target.value)} />
      </div>
      {err && <p className="text-xs text-danger">{err}</p>}
      <div className="flex gap-2">
        <button className="btn btn-primary min-h-10" disabled={busy || !d.title.trim() || d.options.filter((o) => o.label.trim()).length < 2} onClick={() => void send()}>
          올리기
        </button>
        <button className="btn min-h-10" onClick={() => onDone(false)}>
          그만두기
        </button>
      </div>
    </div>
  );
}

const BLANK: Draft = { title: "", why: "", options: [{ label: "" }, { label: "" }], recommended: null };

/** 안건과 투표: what the team still has to decide, each person's vote, and where the result goes. */
export function AgendaView({ runner }: { runner: RunnerApi }) {
  const { settings, status, info } = runner;
  const { folders } = useRepos(runner);
  const [repo, setRepo] = useState("");
  const cwd = repo || folders[0] || "";
  const [list, setList] = useState<Agenda[] | null>(null);
  const [me, setMe] = useState<string | null>(null);
  const [people, setPeople] = useState<string[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (status !== "open" || info?.demo || !cwd) return;
    let stale = false;
    const q = `cwd=${encodeURIComponent(cwd)}`;
    void Promise.all([runnerFetch<{ agendas: Agenda[]; me: string | null }>(settings, `/agenda?${q}`), runnerFetch<{ people: string[] }>(settings, `/charter?${q}`)])
      .then(([a, c]) => {
        if (stale) return;
        setList(a.agendas);
        setMe(a.me);
        setPeople(c.people);
        setErr(null);
      })
      .catch((e: Error) => !stale && setErr(e.message));
    return () => {
      stale = true;
    };
  }, [status, info?.demo, settings, cwd, tick]);

  const act: Act = async <T,>(path: string, body: unknown) => {
    setBusy(true);
    setErr(null);
    try {
      const r = await runnerFetch<T>(settings, path, { method: "POST", body: JSON.stringify({ root: cwd, ...(body as object) }) });
      setTick((n) => n + 1);
      return r;
    } catch (e) {
      setErr((e as Error).message);
      return null;
    } finally {
      setBusy(false);
    }
  };
  async function fromText() {
    const r = await act<{ draft: Draft }>("/agenda/draft", { text });
    if (!r) return;
    setDraft(r.draft);
    setText("");
  }

  return (
    <div className="space-y-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <RepoPicker id="agenda-repo" value={cwd} onChange={setRepo} folders={folders} />
        <button className="btn btn-primary min-h-10 text-xs" onClick={() => setDraft(BLANK)}>
          안건 쓰기
        </button>
      </div>
      {draft ? (
        <AgendaForm
          key={draft.title}
          runner={runner}
          cwd={cwd}
          people={people}
          draft={draft}
          onDone={(ok) => {
            setDraft(null);
            if (ok) setTick((n) => n + 1);
          }}
        />
      ) : (
        <details className="rounded border border-border p-3">
          <summary className="cursor-pointer">대화나 글에서 갈린 점 찾아 안건 만들기</summary>
          <textarea className="input mt-2 min-h-24 w-full" aria-label="대화나 글" placeholder="의견이 갈린 대화를 붙여 넣으면 선택지와 장단점 초안을 씁니다. 올리기 전에 고칠 수 있습니다" value={text} onChange={(e) => setText(e.target.value)} />
          <button className="btn mt-2 min-h-10 text-xs" disabled={busy || !text.trim()} onClick={() => void fromText()}>
            {busy ? "쓰는 중" : "초안 만들기"}
          </button>
        </details>
      )}
      {list?.length === 0 && !draft && <p className="text-muted">안건이 없습니다. 사람이나 AI가 올리면 여기에 모이고, 투표와 결정은 사람만 합니다.</p>}
      {list?.map((a) => (
        <div key={a.id} className={`rounded border ${a.state === "open" && !a.myVote ? "border-accent/60" : "border-border"}`}>
          <button className="flex min-h-11 w-full flex-wrap items-center gap-2 px-3 py-2 text-left" aria-expanded={openId === a.id} onClick={() => setOpenId(openId === a.id ? null : a.id)}>
            <span className={`text-xs ${a.state === "open" ? "text-accent" : a.state === "closed" ? "text-ok" : "text-muted"}`}>{a.state === "open" ? (a.myVote ? "투표함" : "투표하기") : a.state === "closed" ? "정해짐" : "거둠"}</span>
            <span className="min-w-0 flex-1 break-words">{a.title}</span>
            <span className="text-xs text-muted">{a.state === "open" ? `${a.voted.length}${a.voters.length ? `/${a.voters.length}` : ""}명` : when(a.result?.at ?? a.at)}</span>
          </button>
          {openId === a.id && <One a={a} me={me} busy={busy} act={act} />}
        </div>
      ))}
      {err && <p className="text-xs text-danger">{err}</p>}
    </div>
  );
}

function One({ a, me, busy, act }: { a: Agenda; me: string | null; busy: boolean; act: Act }) {
  const [pick, setPick] = useState<string>(a.myVote?.option ?? "");
  const [other, setOther] = useState(a.myVote?.text ?? "");
  const [why, setWhy] = useState(a.myVote?.why ?? "");
  const [say, setSay] = useState("");
  const [decide, setDecide] = useState(false);
  const [final, setFinal] = useState("");
  const [finalWhy, setFinalWhy] = useState("");
  const [section, setSection] = useState<Section>(a.about ? "fixed" : "none");
  const [text, setText] = useState("");
  const guest = useGuest();
  const open = a.state === "open";
  const total = a.votes?.length ?? 0;
  const lead = a.counts ? Object.entries(a.counts).sort((x, y) => y[1] - x[1])[0]?.[0] : undefined;
  const ready = a.waiting.length === 0 && total > 0 && !a.tie && lead !== "other";

  return (
    <div className="space-y-3 border-t border-border p-3">
      <p className="text-xs text-muted">
        {a.by}
        {a.byKind === "ai" && !/AI\)?$/.test(a.by) ? " (AI)" : ""} · {when(a.at)}
        {a.deadline && ` · 마감 ${when(a.deadline)}`}
        {a.about && ` · ${a.about}에 대한 안건`}
      </p>
      {a.why && <p className="whitespace-pre-wrap break-words">{a.why}</p>}
      <div className="grid gap-2 lg:grid-cols-2">
        {a.options.map((o) => (
          <label key={o.id} className={`block space-y-1 rounded border p-3 ${(open ? pick : a.result?.option) === o.id ? "border-accent" : "border-border"} ${open ? "cursor-pointer" : ""}`}>
            <span className="flex items-start gap-2">
              {open && <input type="radio" className="mt-1" name={a.id} checked={pick === o.id} onChange={() => setPick(o.id)} />}
              <span className="min-w-0 flex-1 break-words font-medium">
                {o.id}. {o.label}
              </span>
              {a.counts && <span className="text-xs text-muted">{a.counts[o.id] ?? 0}표</span>}
            </span>
            {a.recommended?.option === o.id && (
              <span className="block text-xs text-accent">
                {a.recommended.by}의 추천{a.recommended.why && `: ${a.recommended.why}`}
              </span>
            )}
            {o.pros.map((p) => (
              <span key={p} className="block text-xs">
                <span className="text-ok">좋은 점</span> {p}
              </span>
            ))}
            {o.cons.map((p) => (
              <span key={p} className="block text-xs">
                <span className="text-warn">걸리는 점</span> {p}
              </span>
            ))}
          </label>
        ))}
        {open && (
          <div className={`space-y-2 rounded border p-3 ${pick === "other" ? "border-accent" : "border-border"}`}>
            <label className="flex items-center gap-2">
              <input type="radio" name={a.id} checked={pick === "other"} onChange={() => setPick("other")} />
              직접 쓰기
            </label>
            <input className="input min-h-10 w-full" aria-label="직접 쓰기 내용" value={other} onFocus={() => setPick("other")} onChange={(e) => setOther(e.target.value)} />
          </div>
        )}
      </div>
      {open && (
        <div className="flex flex-wrap gap-2">
          <input className="input min-h-10 min-w-40 flex-1" aria-label="고른 이유" placeholder="고른 이유 (선택)" value={why} onChange={(e) => setWhy(e.target.value)} />
          <button className="btn btn-primary min-h-10" disabled={busy || !pick || (pick === "other" && !other.trim())} onClick={() => void act(`/agenda/${a.id}/vote`, { option: pick, text: other, why })}>
            {a.myVote ? "투표 바꾸기" : "투표"}
          </button>
          {pick === "other" && other.trim() && (
            <button className="btn min-h-10 text-xs" disabled={busy} onClick={() => void act(`/agenda/${a.id}/option`, { label: other })}>
              모두의 선택지로 더하기
            </button>
          )}
        </div>
      )}
      {open && !a.myVote && <p className="text-xs text-muted">{me ?? "나"}의 표를 내면 지금까지의 결과가 보입니다.</p>}
      {a.votes?.map((v) => (
        <p key={v.who} className="text-xs">
          {v.who}: {v.option === "other" ? `직접 씀 "${v.text}"` : v.option}
          {v.why && <span className="text-muted"> · {v.why}</span>}
          {v.signed === "none" && <span className="text-warn"> · 서명 없음: DevHub를 거치지 않고 적힌 표</span>}
          {v.signed === "unknown" && <span className="text-warn"> · 모르는 PC의 서명</span>}
        </p>
      ))}
      {open && a.waiting.length > 0 && <p className="text-xs text-muted">기다리는 사람: {a.waiting.join(", ")}</p>}
      {a.result && (
        <p className="rounded bg-accent/10 p-2 text-xs">
          {a.state === "closed" ? `${a.result.option}. ${a.result.text}` : "거둔 안건"} · {a.result.by}
          {a.result.why && ` · ${a.result.why}`}
          {a.result.charter && ` · 기획 기준 ${a.result.charter}에 들어감`}
        </p>
      )}
      {a.says.map((s, i) => (
        <p key={i} className="whitespace-pre-wrap break-words text-xs">
          <span className="font-medium">
            {s.who}
            {s.kind === "ai" && !/AI\)?$/.test(s.who) && " (AI)"}
          </span>{" "}
          {s.text}
        </p>
      ))}
      {open && (
        <div className="flex flex-wrap gap-2">
          <input className="input min-h-10 min-w-40 flex-1" aria-label="의견" placeholder="의견 남기기" value={say} onChange={(e) => setSay(e.target.value)} />
          <button
            className="btn min-h-10 text-xs"
            disabled={busy || !say.trim()}
            onClick={async () => {
              if (await act(`/agenda/${a.id}/say`, { text: say })) setSay("");
            }}
          >
            남기기
          </button>
          <button
            className={guest ? "hidden" : "btn min-h-10 text-xs"}
            disabled={!a.votes}
            title={a.votes ? undefined : "투표한 뒤에 정할 수 있습니다"}
            onClick={() => {
              setDecide(!decide);
              setFinal("");
            }}
          >
            결과 정하기
          </button>
        </div>
      )}
      {open && decide && (
        <div className="space-y-2 rounded border border-border p-3">
          {!ready && (
            <p className="text-xs text-warn">
              {a.tie ? "동률입니다." : lead === "other" ? "직접 쓴 의견이 가장 많습니다. 선택지로 더해 다시 투표하는 편이 좋습니다." : "아직 다 모이지 않았습니다."} 지금 정하려면 하나를 고르고 이유를 적으세요(관리 단계만).
            </p>
          )}
          <select className="input min-h-10 w-full" aria-label="정할 선택지" value={final} onChange={(e) => setFinal(e.target.value)}>
            <option value="">투표 결과대로</option>
            {a.options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.id}. {o.label}
              </option>
            ))}
          </select>
          <input className="input min-h-10 w-full" aria-label="정한 이유" placeholder="이유 (투표와 다르게 정할 때는 꼭)" value={finalWhy} onChange={(e) => setFinalWhy(e.target.value)} />
          <div className="flex flex-wrap gap-2">
            <select className="input min-h-10" aria-label="기획 기준의 자리" value={section} onChange={(e) => setSection(e.target.value as Section)}>
              {SECTION.map(([k, l]) => (
                <option key={k} value={k}>
                  {k === "fixed" && a.about ? `${a.about}을 이 내용으로` : l}
                </option>
              ))}
            </select>
            {section !== "none" && (
              <input
                className="input min-h-10 min-w-40 flex-1"
                aria-label="기준에 적을 문장"
                placeholder={section === "folders" ? "역할: 폴더" : section === "stack" ? "이름: 버전" : "기준에 적을 문장 (비우면 선택지 그대로)"}
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              className="btn btn-primary min-h-10"
              disabled={busy || (final ? final !== lead && !finalWhy.trim() : !ready && !(a.deadline && total > 0)) || (section === "folders" && !text.includes(":"))}
              onClick={() => void act(`/agenda/${a.id}/close`, { pick: final && !(ready && final === lead) ? final : undefined, why: finalWhy, apply: section === "none" ? undefined : { section, text } })}
            >
              정하기
            </button>
            <button className="btn min-h-10 text-xs" disabled={busy} onClick={() => void act(`/agenda/${a.id}/drop`, { why: finalWhy })}>
              안건 거두기
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
