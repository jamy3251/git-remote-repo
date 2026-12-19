"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AgendaForm, AgendaView, type Draft } from "@/components/control/agenda-view";
import { CharterView } from "@/components/control/charter-view";
import { FixedRepo } from "@/components/control/repo-picker";
import { RoomDebates } from "@/components/control/room-debates";
import { SyncView } from "@/components/control/sync-view";
import { TroubleView } from "@/components/control/trouble-view";
import { RunnerCallError } from "@/lib/runner/labels";
import { loadRunnerSettings, runnerFetch, type RunnerSettings } from "@/lib/runner/settings";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { useIconBadge, useLooking } from "@/lib/runner/use-icon-badge";

interface Message {
  seq: number;
  at: number;
  who: string;
  kind: "person" | "ai" | "system";
  text: string;
}
interface RoomState {
  seq: number;
  messages: Message[];
  project: string;
  root: string;
  me: string;
  guest: boolean;
  people: string[];
  present: Array<{ who: string; kind: "person" | "ai"; seenAt: number; online: boolean }>;
  thinking: boolean;
  open: { agendas: number; myVote: number; sync: number };
  charter: boolean;
}
type Tab = "talk" | "charter" | "agenda" | "sync" | "debate" | "trouble";
const TABS: Array<[Tab, string]> = [
  ["talk", "대화"],
  ["charter", "기획 기준"],
  ["agenda", "투표"],
  ["sync", "생각 맞추기"],
  ["debate", "토론"],
  ["trouble", "문제 노트"],
];
const KEY = "devhub.together";
const clock = (at: number) => new Date(at).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });

/**
 * A guest's link is kept apart from the owner's own runner token: opening an invitation on the host's PC
 * must not log the host out of the control page.
 */
function loadSettings(): { settings: RunnerSettings; project: string } {
  const project = new URLSearchParams(window.location.search).get("p") ?? "";
  if (/(?:^#|&)rt=/.test(window.location.hash)) {
    const token = decodeURIComponent(window.location.hash.match(/(?:^#|&)rt=([^&]+)/)![1]);
    const settings = { url: window.location.origin, token };
    try {
      window.localStorage.setItem(KEY, JSON.stringify(settings));
    } catch {
      /* private window: the link works until the tab is closed */
    }
    setTimeout(() => window.history.replaceState(window.history.state, "", window.location.pathname), 0);
    return { settings, project: "" };
  }
  if (!project) {
    try {
      const saved = JSON.parse(window.localStorage.getItem(KEY) ?? "null") as RunnerSettings | null;
      if (saved?.token) return { settings: saved, project: "" };
    } catch {
      /* fall through to the owner's settings */
    }
  }
  return { settings: loadRunnerSettings(), project };
}

/** embed: the owner's control page shows one project's room as a channel, with the owner's own connection. */
export function TogetherView({ embed }: { embed?: { settings: RunnerSettings; project: string } } = {}) {
  const [{ settings, project }] = useState(() => embed ?? loadSettings());
  const [state, setState] = useState<RoomState | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [err, setErr] = useState<{ text: string; fatal: boolean } | null>(null);
  const [tab, setTab] = useState<Tab>("talk");
  const [seenNews, setSeenNews] = useState(0);
  const [reload, setReload] = useState(0);
  const seq = useRef(0);

  useEffect(() => {
    if (!settings.token) return;
    let stop = false;
    let first = true;
    async function loop() {
      while (!stop) {
        try {
          const r = await runnerFetch<RoomState>(settings, `/room?cwd=${encodeURIComponent(project)}&since=${seq.current}&wait=${first ? 0 : 20}`);
          if (stop) return;
          first = false;
          // A lower number than ours: the room was started over.
          if (r.seq < seq.current) setMessages(r.messages);
          else if (r.messages.length) setMessages((m) => [...m, ...r.messages.filter((x) => x.seq > (m.at(-1)?.seq ?? 0))].slice(-500));
          seq.current = r.seq;
          setState(r);
          setErr(null);
        } catch (e) {
          if (stop) return;
          const code = e instanceof RunnerCallError ? e.info.code : undefined;
          // Asking again with a dead link only gets this address locked out.
          const fatal = code === "auth_invalid" || code === "auth_locked" || code === "bad_request" || code === "level_forbidden";
          setErr({ text: code === "auth_invalid" ? "초대가 끝났거나 링크가 잘렸습니다. 초대한 사람에게 새 링크를 받아 주세요." : (e as Error).message, fatal });
          if (fatal) return;
          await new Promise((r) => setTimeout(r, 4000));
        }
      }
    }
    void loop();
    return () => {
      stop = true;
    };
  }, [settings, project]);

  // The shared screens were written for the control page; here they only need to reach the runner.
  const runner = useMemo(() => ({ settings, status: "open", info: null, sessions: [], worklog: [] }) as unknown as RunnerApi, [settings]);
  const root = state?.root ?? "";
  const fixed = useMemo(() => ({ root, guest: state?.guest ?? false }), [root, state?.guest]);
  const spoken = messages.filter((m) => m.kind !== "system" && m.who !== state?.me).at(-1)?.seq ?? 0;
  // While the tab is behind others, its title and icon count what was said meanwhile.
  const looking = useLooking();
  const [heard, setHeard] = useState<number | null>(null);
  if (messages.length && (heard === null || (looking && heard !== spoken))) setHeard(spoken);
  useIconBadge({
    title: `${state?.project ?? "우리 방"} · DevHub`,
    count: heard === null ? 0 : messages.filter((m) => m.kind !== "system" && m.who !== state?.me && m.seq > heard).length,
    newsAt: messages.at(-1)?.at ?? 0,
    off: Boolean(embed),
  });
  const lastNews = messages.filter((m) => m.kind === "system").at(-1)?.seq ?? 0;
  const open = useCallback(
    (t: Tab) => {
      setTab(t);
      setSeenNews(lastNews);
      setReload((n) => n + 1);
    },
    [lastNews],
  );

  if (!settings.token) return <p className="card mx-auto max-w-md p-6 text-center text-sm">초대받은 링크로 열어 주세요. 주소 끝의 # 뒤까지 모두 있어야 들어올 수 있습니다.</p>;
  if (err?.fatal) return <p className="card mx-auto max-w-md p-6 text-center text-sm">{err.text}</p>;
  if (!state) return <p className="p-10 text-center text-sm text-muted">{err ? `연결하지 못했습니다. 다시 시도하는 중입니다 (${err.text})` : "방에 들어가는 중…"}</p>;
  const badge: Partial<Record<Tab, number>> = { agenda: state.open.myVote, sync: state.open.sync };

  return (
    <FixedRepo.Provider value={fixed}>
      <div className={`mx-auto flex max-w-4xl flex-col gap-3 ${embed ? "h-full overflow-y-auto px-4 py-3" : ""}`}>
        <header className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {!embed && <h1 className="text-lg font-semibold">{state.project}</h1>}
          <div className="flex flex-wrap gap-x-3 text-xs">
            {state.present.map((p) => (
              <span key={`${p.kind}${p.who}`} className={p.online ? "text-ok" : "text-muted"}>
                {p.who}
                {p.kind === "ai" && !/AI/.test(p.who) && " (AI)"}
                {p.online ? " 있음" : ` ${clock(p.seenAt)}`}
              </span>
            ))}
          </div>
          {err && <span className="text-xs text-warn">다시 연결하는 중</span>}
        </header>
        <nav className="flex flex-wrap border-b sm:gap-1 border-border" aria-label="방 화면">
          {TABS.map(([id, label]) => (
            <button key={id} aria-current={tab === id ? "page" : undefined} className={`min-h-11 border-b-2 px-2.5 sm:px-3 text-sm ${tab === id ? "border-accent" : "border-transparent text-muted"}`} onClick={() => open(id)}>
              {label}
              {badge[id] ? <span className="ml-1.5 rounded-full bg-accent-strong px-1.5 text-[11px] text-white">{badge[id]}</span> : null}
            </button>
          ))}
        </nav>
        {tab !== "talk" && lastNews > seenNews && (
          <button className="rounded border border-accent/60 px-3 py-2 text-left text-xs" onClick={() => open(tab)}>
            {messages.find((m) => m.seq === lastNews)?.text} · 눌러서 새로 보기
          </button>
        )}
        {tab === "talk" && <Talk settings={settings} state={state} messages={messages} runner={runner} onOpen={open} />}
        {tab === "charter" && <CharterView key={reload} runner={runner} />}
        {tab === "agenda" && <AgendaView key={reload} runner={runner} />}
        {tab === "sync" && <SyncView key={reload} runner={runner} />}
        {tab === "debate" && <RoomDebates key={reload} settings={settings} me={state.me} root={root} />}
        {tab === "trouble" && <TroubleView key={reload} runner={runner} />}
      </div>
    </FixedRepo.Provider>
  );
}

function Talk({ settings, state, messages, runner, onOpen }: { settings: RunnerSettings; state: RoomState; messages: Message[]; runner: RunnerApi; onOpen: (t: Tab) => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const placed = useRef(false);
  const last = messages.at(-1)?.seq ?? 0;

  useEffect(() => {
    const el = list.current;
    // Follow the talk unless the reader has scrolled up to read.
    if (el && (!placed.current || el.scrollHeight - el.scrollTop - el.clientHeight < 240)) el.scrollTop = el.scrollHeight;
    if (last) placed.current = true;
  }, [last, state.thinking]);

  async function call<T>(key: string, path: string, body: object): Promise<T | null> {
    setBusy(key);
    setErr(null);
    try {
      return await runnerFetch<T>(settings, path, { method: "POST", body: JSON.stringify({ root: state.root, ...body }) });
    } catch (e) {
      setErr((e as Error).message);
      return null;
    } finally {
      setBusy(null);
    }
  }
  async function send(ask: boolean) {
    const t = text.trim();
    if (!t || busy) return;
    if (await call(ask ? "ask" : "say", ask ? "/room/ask" : "/room/say", { text: t })) setText("");
  }
  async function toAgenda() {
    const said = messages.filter((m) => m.kind !== "system").slice(-40);
    const r = await call<{ draft: Draft }>("draft", "/agenda/draft", { text: said.map((m) => `${m.who}: ${m.text}`).join("\n") });
    if (r) setDraft(r.draft);
  }
  const talked = messages.filter((m) => m.kind !== "system").length;

  return (
    <div className="space-y-3 text-sm">
      {(state.open.myVote > 0 || state.open.sync > 0 || !state.charter) && (
        <div className="space-y-1 rounded border border-border p-3">
          {!state.charter && <p>{state.guest ? "아직 기획 기준이 없습니다. 초대한 사람이 적으면 여기서 함께 봅니다." : "먼저 기획 기준을 적어 두면 두 사람의 AI가 같은 글을 읽고 시작합니다."} <button className="underline" onClick={() => onOpen("charter")}>기획 기준 열기</button></p>}
          {state.open.myVote > 0 && <p>내 표를 기다리는 안건이 {state.open.myVote}개 있습니다. <button className="underline" onClick={() => onOpen("agenda")}>투표하러 가기</button></p>}
          {state.open.sync > 0 && <p>답을 기다리는 생각 맞추기가 있습니다. <button className="underline" onClick={() => onOpen("sync")}>답하러 가기</button></p>}
        </div>
      )}
      <div ref={list} className="h-[52vh] min-h-64 space-y-2 overflow-y-auto rounded border border-border p-3" aria-live="polite">
        {messages.length === 0 && <p className="text-muted">아직 나눈 말이 없습니다. 첫 말을 남겨 보세요.</p>}
        {messages.map((m) =>
          m.kind === "system" ? (
            <p key={m.seq} className="text-xs text-muted">
              {clock(m.at)} {m.text}
            </p>
          ) : (
            <div key={m.seq} className={`w-fit max-w-[85%] rounded-lg px-3 py-2 ${m.kind === "person" && m.who === state.me ? "ml-auto bg-accent-strong/30" : m.kind === "ai" ? "border border-border" : "bg-surface-2"}`}>
              <p className="text-xs text-muted">
                {m.who}
                {m.kind === "ai" && !/AI/.test(m.who) && " (AI)"} · {clock(m.at)}
              </p>
              <p className="whitespace-pre-wrap break-words">{m.text}</p>
            </div>
          ),
        )}
        {state.thinking && <p className="text-xs text-muted">관제 AI가 답을 쓰는 중</p>}
      </div>
      <textarea
        className="input min-h-20 w-full"
        aria-label="할 말"
        placeholder="할 말 (Enter로 보내기, Shift+Enter로 줄바꿈)"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
          e.preventDefault();
          void send(false);
        }}
      />
      <div className="flex flex-wrap gap-2">
        <button className="btn btn-primary min-h-11" disabled={busy !== null || !text.trim()} onClick={() => void send(false)}>
          보내기
        </button>
        <button className="btn min-h-11" disabled={busy !== null || !text.trim() || state.thinking} onClick={() => void send(true)}>
          AI에게 묻기
        </button>
        <button className="btn min-h-11" disabled={busy !== null || talked < 2} onClick={() => void toAgenda()}>
          {busy === "draft" ? "의견이 갈린 곳을 찾는 중" : "이 대화로 투표 만들기"}
        </button>
      </div>
      {err && <p className="text-xs text-danger">{err}</p>}
      {draft && (
        <AgendaForm
          key={draft.title}
          runner={runner}
          cwd={state.root}
          people={state.people}
          draft={draft}
          onDone={(ok) => {
            setDraft(null);
            if (ok) onOpen("agenda");
          }}
        />
      )}
      {state.guest && <ConnectAi settings={settings} />}
    </div>
  );
}

/** How a guest brings their own AI. The token for it came in the invitation text, not here: this page only holds the person's. */
function ConnectAi({ settings }: { settings: RunnerSettings }) {
  return (
    <details className="rounded border border-border p-3">
      <summary className="cursor-pointer">내 AI도 이 방에 데려오기</summary>
      <p className="mt-2 text-xs text-muted">초대 글에 있는 명령을 내 컴퓨터의 프로젝트 폴더에서 한 번 실행하면, 내 Claude Code가 기획 기준을 읽고 이 방에서 말합니다. 방 주소는 {settings.url} 입니다. AI는 의견과 안건만 내고 투표는 하지 못합니다.</p>
    </details>
  );
}
