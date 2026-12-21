"use client";

import { useEffect, useState } from "react";
import type { WebChat, WebChatTurn } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { fmtTime } from "./labels";
import { RepoPicker, useRepos } from "./repo-picker";

const base = (p: string) => p.split(/[\\/]/).filter(Boolean).at(-1) ?? p;
const sameDir = (a: string, b: string) => a.replace(/[\\/]+$/, "").toLowerCase() === b.replace(/[\\/]+$/, "").toLowerCase();
export const chatFrom = (c: WebChat) => (c.source === "커넥터" ? `${c.by ?? "웹 AI"}(커넥터)` : c.source === "붙여 넣기" ? "붙여 넣음" : c.source);

/** Web conversations kept on this PC (runner/src/webchats.ts): those of `root` first. */
export function useWebChats(runner: RunnerApi, root?: string | null, query = "") {
  const { settings, status, info, rev } = runner;
  const [chats, setChats] = useState<WebChat[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (status !== "open" || info?.demo) return;
    let stale = false;
    const t = setTimeout(() => {
      runnerFetch<{ chats: WebChat[] }>(settings, `/webchats?limit=200${root ? `&root=${encodeURIComponent(root)}` : ""}${query.trim() ? `&q=${encodeURIComponent(query.trim())}` : ""}`)
        .then((r) => {
          if (stale) return;
          setChats(r.chats);
          setError(null);
        })
        .catch((e: Error) => !stale && setError(e.message));
    }, 200);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [settings, status, info?.demo, rev.webchats, root, query]);
  return { chats, error };
}

/** A select of web conversations to start from, for the new task form and the paste bundle. */
export function WebChatSelect({ runner, root, value, onChange, label = "참고할 웹 대화 (선택)" }: { runner: RunnerApi; root: string; value: string; onChange: (id: string) => void; label?: string }) {
  const { chats } = useWebChats(runner, root || null);
  if (!chats?.length) return null;
  const mine = (c: WebChat) => !!root && c.projects.some((p) => sameDir(p, root));
  return (
    <label className="block">
      <span className="label">{label}</span>
      <select className="input min-h-10 text-sm" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">없음</option>
        {chats.slice(0, 80).map((c) => (
          <option key={c.id} value={c.id}>
            {mine(c) ? "[이 프로젝트] " : ""}
            {chatFrom(c)} · {c.title.slice(0, 60)} · {fmtTime(c.updatedAt)}
          </option>
        ))}
      </select>
      {value && <span className="mt-1 block text-xs text-muted">그 대화의 요청·결정·마지막 주고받음을 정리 문서로 만들어 AI가 먼저 읽게 합니다.</span>}
    </label>
  );
}

/** Bringing conversations in: the service's own export file, or a chat copied from any web page. */
function ImportBox({ runner, first }: { runner: RunnerApi; first: boolean }) {
  const [open, setOpen] = useState<boolean | null>(null);
  const [filePath, setFilePath] = useState("");
  const [paste, setPaste] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  async function send(body: unknown) {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const r = await runnerFetch<{ added: number; updated: number; read: number }>(runner.settings, "/webchats/import", { method: "POST", body: JSON.stringify(body) });
      setMsg(`대화 ${r.read}개를 읽어 새로 ${r.added}개, 이어진 것 ${r.updated}개를 넣었습니다.`);
      setPaste("");
      setTitle("");
      setFilePath("");
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function upload(f: File) {
    if (f.size > 40 * 1024 * 1024) return setErr("40MB가 넘는 파일은 브라우저로 보내지 못합니다. 러너 PC의 파일 경로를 적어 주세요");
    const bytes = new Uint8Array(await f.arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    await send({ data: btoa(bin) });
  }

  return (
    <details className="rounded border border-border px-3 py-2" open={open ?? first} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="min-h-8 cursor-pointer text-sm font-medium">웹 대화 가져오기</summary>
      <div className="mt-2 space-y-3 text-xs">
        <ol className="list-decimal space-y-1 pl-5 leading-5 text-muted">
          <li>claude.ai: 설정 → 개인정보 → 데이터 내보내기. ChatGPT: 설정 → 데이터 제어 → 데이터 내보내기. 메일로 오는 zip을 받으세요.</li>
          <li>그 zip(또는 안의 conversations.json)을 아래에 넣으세요. 같은 파일을 다시 넣으면 그 뒤에 이어진 대화만 새로 반영됩니다.</li>
        </ol>
        <div className="flex flex-wrap items-center gap-2">
          <label className="btn min-h-10 cursor-pointer">
            파일 고르기
            <input type="file" accept=".zip,.json" className="sr-only" disabled={busy} onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])} />
          </label>
          <input className="input min-h-10 min-w-0 flex-1 font-mono text-xs" value={filePath} placeholder="또는 러너 PC의 경로 (C:\Users\…\Downloads\data.zip)" onChange={(e) => setFilePath(e.target.value)} />
          <button className="btn min-h-10" disabled={busy || !filePath.trim()} onClick={() => void send({ path: filePath })}>
            가져오기
          </button>
        </div>
        <div className="space-y-1.5">
          <span className="text-muted">Gemini 등 다른 채팅은 대화를 복사해 붙여 넣으세요. 「나:」「Gemini:」처럼 말한 사람으로 시작하는 줄로 나눕니다.</span>
          <input className="input min-h-10 text-sm" value={title} maxLength={200} placeholder="제목 (비우면 첫 요청)" onChange={(e) => setTitle(e.target.value)} />
          <textarea className="input min-h-20 text-xs" value={paste} placeholder={"나: 로그인은 어떻게 할까?\nGemini: 쿠키 세션을 권합니다…"} onChange={(e) => setPaste(e.target.value)} />
          <button className="btn min-h-10" disabled={busy || !paste.trim()} onClick={() => void send({ text: paste, title })}>
            붙여 넣은 대화 넣기
          </button>
        </div>
        <p className="text-muted">연결한 웹 AI가 지금 대화를 남기게 할 수도 있습니다: 그 채팅에서 &quot;이 대화 DevHub에 남겨 줘&quot;라고 말하세요.</p>
        {busy && <p className="text-muted">읽는 중…</p>}
        {msg && <p className="text-ok">{msg}</p>}
        {err && <p className="text-danger">{err}</p>}
      </div>
    </details>
  );
}

const TARGETS = [
  { id: "claude", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "claude-print", label: "Claude 한 번 실행" },
  { id: "codex-exec", label: "Codex 한 번 실행" },
];

/** 이어받기 → 웹 대화: work from one, link it to projects, or put it in the library as knowledge. */
export function WebChatsPane({ runner, onStarted }: { runner: RunnerApi; onStarted?: () => void }) {
  const all = useRepos(runner).folders;
  const top = (runner.info?.cwdRoot ?? "").replace(/[\\/]+$/, "").toLowerCase();
  // Only projects this runner may open, never the folder that holds them all.
  const folders = all.filter((f) => !!top && f.toLowerCase().startsWith(top) && !sameDir(f, top));
  const [query, setQuery] = useState("");
  const [repo, setRepo] = useState("");
  const [picked, setPicked] = useState<WebChat | null>(null);
  const folder = repo || picked?.projects[0] || folders[0] || "";
  const { chats, error } = useWebChats(runner, folder || null, query);
  const [target, setTarget] = useState("claude");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [brief, setBrief] = useState<string | null>(null);
  const [turns, setTurns] = useState<WebChatTurn[] | null>(null);
  const [sure, setSure] = useState(false);
  const chat = (picked && chats?.find((c) => c.id === picked.id)) ?? picked;
  const linked = !!chat && !!folder && chat.projects.some((p) => sameDir(p, folder));
  const learned = chat?.knowledge.find((k) => sameDir(k.root, folder));

  async function act<T>(name: string, route: string, body: unknown): Promise<T | null> {
    if (!chat) return null;
    setBusy(name);
    setErr(null);
    setMsg(null);
    try {
      return await runnerFetch<T>(runner.settings, `/webchats/${chat.id}/${route}`, { method: "POST", body: JSON.stringify(body) });
    } catch (e) {
      setErr((e as Error).message);
      return null;
    } finally {
      setBusy(null);
    }
  }
  const pick = (c: WebChat | null) => {
    setPicked(c);
    setBrief(null);
    setTurns(null);
    setMsg(null);
    setErr(null);
    setSure(false);
  };

  return (
    <div className="space-y-3 text-sm">
      <ImportBox runner={runner} first={chats !== null && chats.length === 0 && !query} />
      {chats !== null && (chats.length > 0 || query) && (
        <input className="input min-h-10 w-full" placeholder="제목·요청으로 찾기" value={query} onChange={(e) => setQuery(e.target.value)} />
      )}
      {error && <p className="text-xs text-danger">{error}</p>}
      <ul className="max-h-80 space-y-1 overflow-y-auto">
        {(chats ?? []).map((c) => (
          <li key={c.id}>
            <button className={`w-full rounded border px-2 py-2 text-left ${chat?.id === c.id ? "border-accent bg-accent/10" : "border-border"}`} onClick={() => pick(c)}>
              <div className="flex items-center gap-2">
                <span className="shrink-0 rounded border border-border px-1 text-[11px] text-muted">{chatFrom(c)}</span>
                <span className="truncate font-medium">{c.title}</span>
                <span className="ml-auto shrink-0 text-[11px] text-muted">{fmtTime(c.updatedAt)}</span>
              </div>
              {c.lastPrompt && c.lastPrompt !== c.title && <div className="mt-0.5 truncate text-xs text-muted">마지막 요청: {c.lastPrompt}</div>}
              <div className="truncate text-[11px] text-muted">
                {c.turns}턴{c.projects.length ? ` · 연결: ${c.projects.map(base).join(", ")}` : ""}
                {c.knowledge.length ? ` · 자료실 ${c.knowledge.length}곳` : ""}
              </div>
            </button>
          </li>
        ))}
      </ul>

      {chat && (
        <div className="space-y-2.5 rounded border border-border p-2.5">
          <div className="text-xs">
            <b>{chat.title}</b> ({chatFrom(chat)}, {chat.turns}턴)
          </div>
          {chat.summary && <p className="whitespace-pre-wrap text-xs leading-5 text-muted">{chat.summary}</p>}
          <div className="flex">
            <RepoPicker id="webchat-repo" value={folder} onChange={setRepo} folders={folders} />
          </div>

          <div className="space-y-1.5">
            <div className="text-xs font-medium">이 흐름으로 작업하기</div>
            <div className="flex flex-wrap gap-1">
              {TARGETS.map((t) => (
                <button key={t.id} className={`btn min-h-9 text-xs ${target === t.id ? "border-accent text-accent" : ""}`} onClick={() => setTarget(t.id)}>
                  {t.label}
                </button>
              ))}
            </div>
            <input className="input min-h-10 w-full" placeholder="덧붙일 말 (예: 대화에서 정한 대로 discount.js 만들고 테스트까지)" value={note} maxLength={400} onChange={(e) => setNote(e.target.value)} />
            <div className="flex flex-wrap gap-2">
              <button
                className="btn btn-primary min-h-10 flex-1"
                disabled={busy !== null || !folder}
                onClick={async () => {
                  const r = await act<{ session?: { name: string }; queued?: unknown }>("work", "work", { folder, target, note });
                  if (r?.session) {
                    setMsg(`시작했습니다: ${r.session.name}`);
                    onStarted?.();
                  } else if (r?.queued) setMsg("자리가 없어 대기열에 넣었습니다");
                }}
              >
                {busy === "work" ? "준비하는 중…" : "이 흐름으로 작업 시작"}
              </button>
              <button
                className="btn min-h-10 text-xs"
                disabled={busy !== null || !folder}
                onClick={async () => {
                  const r = await act<{ brief: string }>("brief", "work", { folder, target, note, dryRun: true });
                  if (r) setBrief(r.brief);
                }}
              >
                정리 문서 보기
              </button>
              <button
                className="btn min-h-10 text-xs"
                disabled={busy !== null}
                onClick={async () => {
                  setBusy("turns");
                  try {
                    setTurns((await runnerFetch<{ turns: WebChatTurn[] }>(runner.settings, `/webchats/${chat.id}`)).turns);
                  } catch (e) {
                    setErr((e as Error).message);
                  } finally {
                    setBusy(null);
                  }
                }}
              >
                내역 보기
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2.5 text-xs">
            <span className="min-w-0 flex-1 text-muted">
              {linked ? `${base(folder)}에 연결됨: 그 프로젝트의 AI가 devhub_chats로 읽습니다.` : `${base(folder) || "프로젝트"}에 연결하면 그 프로젝트의 AI(커넥터의 웹 AI 포함)가 이 대화를 찾아 읽습니다.`}
            </span>
            <button className="btn min-h-9 text-xs" disabled={busy !== null || !folder} onClick={() => void act("link", "link", { root: folder, on: !linked })}>
              {linked ? "연결 끊기" : "이 프로젝트에 연결"}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="min-w-0 flex-1 text-muted">{learned ? `자료실에 있음(${learned.visibility === "team" ? "팀" : "나만"}). 대화가 이어졌으면 다시 넣어 새 판으로 바꿉니다.` : "자료실에 지식으로 넣기: 나만은 내 자료실 검색에만, 팀은 저장소(.devhub/library)에 들어가 팀원과 AI의 프로젝트 지식이 됩니다."}</span>
            {(["private", "team"] as const).map((v) => (
              <button
                key={v}
                className="btn min-h-9 text-xs"
                disabled={busy !== null || !folder}
                onClick={async () => {
                  const r = await act<{ status: string }>("learn", "learn", { root: folder, visibility: v });
                  if (r) setMsg(r.status === "unchanged" ? "이미 같은 내용이 자료실에 있습니다" : `자료실에 넣었습니다(${v === "team" ? "팀" : "나만"})`);
                }}
              >
                {v === "team" ? "팀 지식으로" : "나만 보는 자료로"}
              </button>
            ))}
          </div>

          <div className="flex justify-end">
            <button
              className={`min-h-8 text-xs ${sure ? "text-danger" : "text-muted hover:text-foreground"}`}
              disabled={busy !== null}
              onClick={async () => {
                if (!sure) return setSure(true);
                if (await act("delete", "delete", {})) {
                  pick(null);
                  setMsg("DevHub에 가져온 사본을 지웠습니다(웹 서비스의 대화와 자료실에 넣은 것은 그대로)");
                }
              }}
            >
              {sure ? "정말 지우기: DevHub의 사본만 지워지고 되돌릴 수 없습니다" : "DevHub에서 지우기"}
            </button>
          </div>
        </div>
      )}
      {msg && <p className="text-xs text-ok">{msg}</p>}
      {err && <p className="text-xs text-danger">{err}</p>}
      {turns && (
        <div className="max-h-96 space-y-2 overflow-y-auto rounded border border-border p-2">
          {turns.map((t, i) => (
            <div key={i}>
              <div className="text-[11px] text-muted">{t.role === "user" ? "사람" : chat ? chatFrom(chat) : "AI"}</div>
              <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed">{t.text}</p>
            </div>
          ))}
        </div>
      )}
      {brief !== null && <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded border border-border p-2 text-[11px]">{brief}</pre>}
    </div>
  );
}
