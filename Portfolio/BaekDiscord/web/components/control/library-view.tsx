"use client";

import { useEffect, useRef, useState } from "react";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { RepoPicker, useRepos, when } from "./repo-picker";

type Visibility = "private" | "team" | "people";
interface LibraryItem {
  id: string;
  title: string;
  source: "file" | "notion" | "paste" | "url";
  origin: string;
  format: string;
  method: string;
  chars: number;
  warnings: string[];
  version: number;
  visibility: Visibility;
  people: string[];
  tags: string[];
  addedBy: string;
  updatedAt: number;
}
interface Hit {
  id: string;
  ref: string;
  title: string;
  text: string;
}
interface AddResult {
  item: LibraryItem;
  status: "created" | "updated" | "unchanged";
  items: LibraryItem[];
}
interface Outcome {
  name: string;
  ok: boolean;
  text: string;
  warnings: string[];
}

const SCOPE: Record<Visibility, { label: string; what: string }> = {
  private: { label: "나만", what: "이 PC에만 둡니다. git에 올라가지 않습니다." },
  team: { label: "팀", what: "저장소의 .devhub/library에 들어갑니다. 커밋하면 팀이 함께 봅니다." },
  people: { label: "사람 지정", what: "이 PC에 두고, 고른 이름의 계정으로 접속한 사람만 봅니다." },
};
const SCOPES: Visibility[] = ["private", "team", "people"];
const SOURCE: Record<LibraryItem["source"], string> = { file: "파일", notion: "노션", paste: "붙여넣기", url: "주소" };
const STATUS: Record<AddResult["status"], string> = { created: "넣음", updated: "새 판으로 바꿈", unchanged: "이미 같은 내용" };
const MAX_UPLOAD = 30 * 1024 * 1024;
const names = (s: string) =>
  s
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(new Error("파일을 읽지 못했습니다"));
    r.readAsDataURL(file);
  });
}

/**
 * 자료실: documents the team already has (hwp, pdf, docx, pptx, xlsx, subtitles, video, Notion), read into
 * text once and searchable, each with one choice of who may see it.
 */
export function LibraryView({ runner }: { runner: RunnerApi }) {
  const { settings, status, info } = runner;
  const { folders } = useRepos(runner);
  const [repo, setRepo] = useState("");
  const cwd = repo || folders[0] || "";
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [accounts, setAccounts] = useState<string[]>([]);
  const [tick, setTick] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // Adding
  const [way, setWay] = useState<"file" | "path" | "paste">("file");
  const [scope, setScope] = useState<Visibility>("private");
  const [scopePeople, setScopePeople] = useState("");
  const [pcPath, setPcPath] = useState("");
  const [paste, setPaste] = useState({ title: "", text: "" });
  const [outcomes, setOutcomes] = useState<Outcome[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);

  // Notion
  const [notion, setNotion] = useState({ token: "", search: "", zip: "" });
  const [notionNote, setNotionNote] = useState<string | null>(null);

  // List
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [bulkPeople, setBulkPeople] = useState<string[]>([]);
  const [bulkFree, setBulkFree] = useState("");
  const [open, setOpen] = useState<{ id: string; text: string } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[] | null>(null);

  useEffect(() => {
    if (status !== "open" || info?.demo || !cwd) return;
    let stale = false;
    void runnerFetch<{ items: LibraryItem[] }>(settings, `/library?cwd=${encodeURIComponent(cwd)}`)
      .then((r) => {
        if (stale) return;
        setItems(r.items);
        setErr(null);
      })
      .catch((e: Error) => !stale && setErr(e.message));
    // Account names for "사람 지정"; a non-admin account cannot list them and types names instead.
    void runnerFetch<{ accounts: Array<{ name: string; revokedAt: number | null }> }>(settings, "/accounts")
      .then((r) => !stale && setAccounts([...new Set(r.accounts.filter((a) => !a.revokedAt).map((a) => a.name))]))
      .catch(() => !stale && setAccounts([]));
    return () => {
      stale = true;
    };
  }, [status, info?.demo, settings, cwd, tick]);

  const post = <T,>(path: string, body: object) => runnerFetch<T>(settings, path, { method: "POST", body: JSON.stringify({ root: cwd, ...body }) });
  const addBody = () => ({ visibility: scope, people: scope === "people" ? names(scopePeople) : [] });
  const scopeReady = scope !== "people" || names(scopePeople).length > 0;
  const noteOf = (name: string, r: AddResult): Outcome => ({ name, ok: true, text: `${STATUS[r.status]} · ${r.item.format} · ${r.item.chars.toLocaleString()}자${r.item.version > 1 ? ` · ${r.item.version}판` : ""}`, warnings: r.item.warnings });

  async function addFiles(list: FileList | null) {
    if (!list?.length) return;
    setBusy("add");
    const out: Outcome[] = [];
    for (const f of Array.from(list)) {
      if (f.size > MAX_UPLOAD) {
        out.push({ name: f.name, ok: false, text: "30MB를 넘습니다. '이 PC의 경로'로 넣으세요.", warnings: [] });
        continue;
      }
      try {
        const r = await post<AddResult>("/library", { name: f.name, data: await toBase64(f), ...addBody() });
        out.push(noteOf(f.name, r));
        setItems(r.items);
      } catch (e) {
        out.push({ name: f.name, ok: false, text: (e as Error).message, warnings: [] });
      }
      setOutcomes([...out]);
    }
    if (fileRef.current) fileRef.current.value = "";
    setBusy(null);
  }

  async function addOne(name: string, body: object, done: () => void) {
    setBusy("add");
    try {
      const r = await post<AddResult>("/library", { ...body, ...addBody() });
      setOutcomes([noteOf(name, r)]);
      setItems(r.items);
      done();
    } catch (e) {
      setOutcomes([{ name, ok: false, text: (e as Error).message, warnings: [] }]);
    } finally {
      setBusy(null);
    }
  }

  async function importNotion() {
    setBusy("notion");
    setNotionNote(null);
    try {
      const body = notion.zip.trim() ? { zip: notion.zip.trim() } : { token: notion.token, search: notion.search.trim() || undefined };
      const r = await post<{ added: LibraryItem[]; items: LibraryItem[] }>("/library/notion", { ...body, visibility: "private" });
      setItems(r.items);
      setNotionNote(r.added.length ? `${r.added.length}개를 '나만'으로 가져왔습니다. 팀과 볼 것은 아래 목록에서 골라 범위를 바꾸세요.` : "가져올 페이지가 없습니다. 노션에서 그 페이지를 통합에 공유했는지 확인하세요.");
      // The token is for this one import: it leaves the screen too.
      setNotion({ token: "", search: "", zip: "" });
      setErr(null);
    } catch (e) {
      setNotionNote(null);
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function setVisibility(v: Visibility) {
    const people = v === "people" ? [...new Set([...bulkPeople, ...names(bulkFree)])] : [];
    setBusy("scope");
    try {
      const r = await post<{ items: LibraryItem[] }>("/library/visibility", { ids: [...picked], visibility: v, people });
      setItems(r.items);
      setPicked(new Set());
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function preview(id: string) {
    if (open?.id === id) return setOpen(null);
    try {
      const r = await runnerFetch<{ text: string }>(settings, `/library/${id}?cwd=${encodeURIComponent(cwd)}`);
      setOpen({ id, text: r.text });
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  async function remove(id: string) {
    setBusy("remove");
    try {
      const r = await post<{ items: LibraryItem[] }>(`/library/${id}/remove`, {});
      setItems(r.items);
      setRemoving(null);
      if (open?.id === id) setOpen(null);
      setPicked((p) => new Set([...p].filter((x) => x !== id)));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function search() {
    if (!q.trim()) return setHits(null);
    try {
      const r = await runnerFetch<{ hits: Hit[] }>(settings, `/library/search?cwd=${encodeURIComponent(cwd)}&q=${encodeURIComponent(q.trim())}`);
      setHits(r.hits);
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  if (info?.demo) return <p className="card px-3 py-6 text-center text-sm text-muted">데모에서는 자료실을 쓸 수 없습니다.</p>;
  if (status !== "open") return <p className="card px-3 py-6 text-center text-sm text-muted">러너에 연결되면 표시됩니다</p>;

  const toggle = (id: string) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const allPicked = items.length > 0 && picked.size === items.length;
  const bulkPeopleReady = bulkPeople.length > 0 || names(bulkFree).length > 0;
  const tab = (id: typeof way, label: string) => (
    <button className={`rounded px-2.5 py-1.5 text-xs ${way === id ? "bg-surface-2 font-medium" : "text-muted hover:bg-surface-2"}`} onClick={() => setWay(id)}>
      {label}
    </button>
  );
  const badge = (it: LibraryItem) => (
    <span className={`rounded border px-1 text-[10px] ${it.visibility === "team" ? "border-accent/60 text-accent" : it.visibility === "people" ? "border-warn/60 text-warn" : "border-border text-muted"}`}>
      {SCOPE[it.visibility].label}
      {it.visibility === "people" && it.people.length ? `: ${it.people.join(", ")}` : ""}
    </span>
  );

  return (
    <div className="space-y-3">
      <section className="card space-y-3 px-3 py-3">
        <RepoPicker id="library-repo" value={cwd} onChange={setRepo} folders={folders} />
        {!cwd && <p className="text-xs text-muted">프로젝트 폴더를 고르세요.</p>}
        <div className="flex flex-wrap items-center gap-1">
          {tab("file", "파일 고르기")}
          {tab("path", "이 PC의 경로")}
          {tab("paste", "붙여넣기")}
        </div>

        {way === "file" && (
          <div className="space-y-1.5">
            <input ref={fileRef} type="file" multiple className="block w-full text-xs text-muted file:mr-3 file:rounded file:border file:border-border file:bg-surface-2 file:px-3 file:py-2 file:text-xs file:text-foreground" disabled={!cwd || !!busy || !scopeReady} onChange={(e) => void addFiles(e.target.files)} />
            <p className="text-[11px] leading-5 text-muted">hwp · hwpx · pdf · docx · pptx · xlsx · md · txt · html · 자막(srt, vtt) · 영상(옆의 자막이나 영상 안 자막). 파일 하나 30MB까지, 여러 개를 한 번에 고를 수 있습니다.</p>
          </div>
        )}
        {way === "path" && (
          <div className="flex flex-wrap items-center gap-2">
            <input className="input min-h-9 min-w-0 flex-1 font-mono text-sm" value={pcPath} placeholder="예) D:\문서\기획서.hwp" onChange={(e) => setPcPath(e.target.value)} />
            <button className="btn btn-primary min-h-9 text-xs" disabled={!cwd || !!busy || !pcPath.trim() || !scopeReady} onClick={() => void addOne(pcPath.trim(), { path: pcPath.trim() }, () => setPcPath(""))}>
              {busy === "add" ? "읽는 중…" : "읽어서 넣기"}
            </button>
            <p className="w-full text-[11px] leading-5 text-muted">큰 파일과 영상은 이쪽이 낫습니다. 러너가 그 자리에서 읽고, 원본은 옮기지 않습니다.</p>
          </div>
        )}
        {way === "paste" && (
          <div className="space-y-2">
            <input className="input min-h-9 w-full text-sm" value={paste.title} placeholder="제목" onChange={(e) => setPaste((p) => ({ ...p, title: e.target.value }))} />
            <textarea className="input min-h-32 w-full text-sm leading-6" value={paste.text} placeholder="글을 그대로 붙여 넣으세요" onChange={(e) => setPaste((p) => ({ ...p, text: e.target.value }))} />
            <div className="flex flex-wrap items-center gap-2">
              <button className="btn btn-primary min-h-9 text-xs" disabled={!cwd || !!busy || !paste.text.trim() || !scopeReady} onClick={() => void addOne(paste.title.trim() || "붙여넣은 글", { text: paste.text, title: paste.title.trim() || undefined }, () => setPaste({ title: "", text: "" }))}>
                {busy === "add" ? "넣는 중…" : "넣기"}
              </button>
              <span className="text-[11px] leading-5 text-muted">NotebookLM · Claude 노트 · 구글 문서처럼 밖에서 바로 읽을 수 없는 곳의 글은 여기 붙이거나, 내보낸 파일(docx · pdf · md)을 넣으세요.</span>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border pt-2.5 text-xs">
          <span className="text-muted">넣을 때 공개 범위</span>
          {SCOPES.map((v) => (
            <label key={v} className="flex items-center gap-1.5">
              <input type="radio" name="library-scope" checked={scope === v} onChange={() => setScope(v)} />
              {SCOPE[v].label}
            </label>
          ))}
          {scope === "people" && <input className="input min-h-8 w-56 text-xs" value={scopePeople} placeholder={accounts.length ? `이름 (쉼표) 예) ${accounts.slice(0, 2).join(", ")}` : "이름 (쉼표)"} onChange={(e) => setScopePeople(e.target.value)} />}
          <span className="w-full text-[11px] text-muted">{SCOPE[scope].what}</span>
        </div>

        {outcomes.length > 0 && (
          <ul className="space-y-1 border-t border-border pt-2 text-xs">
            {outcomes.map((o, i) => (
              <li key={i}>
                <span className="font-medium">{o.name}</span>
                <span className={o.ok ? "text-muted" : "text-danger"}> · {o.text}</span>
                {o.warnings.map((w, j) => (
                  <span key={j} className="block pl-3 text-warn">
                    주의: {w}
                  </span>
                ))}
              </li>
            ))}
          </ul>
        )}
        {err && <p className="text-xs text-danger">{err}</p>}
      </section>

      <section className="card">
        <header className="border-b border-border px-3 py-2.5">
          <h3 className="text-sm font-medium">노션에서 가져오기</h3>
          <p className="mt-0.5 text-xs leading-5 text-muted">
            노션에서 통합(integration)을 만들고, 가져올 페이지를 그 통합에 공유한 뒤 토큰을 넣으세요. 토큰은 이번 한 번만 쓰고 어디에도 저장하지 않습니다. 가져온 글은 모두 <span className="text-foreground">나만</span>으로 들어옵니다. 노션에서 누가 볼 수 있었는지는 DevHub가 알 수 없어서, 팀과 볼 것은 아래에서 직접 고릅니다.
          </p>
        </header>
        <div className="grid gap-2 px-3 py-2.5 sm:grid-cols-[1fr_1fr_auto]">
          <input className="input min-h-9 text-sm" type="password" autoComplete="off" value={notion.token} placeholder="통합 토큰" onChange={(e) => setNotion((n) => ({ ...n, token: e.target.value }))} />
          <input className="input min-h-9 text-sm" value={notion.search} placeholder="찾을 말 (비우면 공유받은 페이지 전부, 30개까지)" onChange={(e) => setNotion((n) => ({ ...n, search: e.target.value }))} />
          <button className="btn min-h-9 text-xs" disabled={!cwd || !!busy || (!notion.token.trim() && !notion.zip.trim())} onClick={() => void importNotion()}>
            {busy === "notion" ? "가져오는 중…" : "가져오기"}
          </button>
          <input className="input min-h-9 font-mono text-sm sm:col-span-3" value={notion.zip} placeholder="토큰 없이: 노션 내보내기 zip의 경로 (예: D:\Downloads\Export-xxxx.zip)" onChange={(e) => setNotion((n) => ({ ...n, zip: e.target.value }))} />
        </div>
        {notionNote && <p className="px-3 pb-2.5 text-xs text-muted">{notionNote}</p>}
      </section>

      <section className="card">
        <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5">
          <h3 className="text-sm font-medium">
            자료 <span className="text-muted">{items.length}개</span>
          </h3>
          <span className="ml-auto flex gap-1.5">
            <input className="input min-h-8 w-48 text-xs" value={q} placeholder="자료 안에서 찾기" onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void search()} />
            <button className="btn min-h-8 text-xs" disabled={!cwd} onClick={() => void search()}>
              찾기
            </button>
            <button className="btn min-h-8 text-xs" onClick={() => setTick((n) => n + 1)}>
              새로 고침
            </button>
          </span>
        </header>

        {hits && (
          <div className="border-b border-border px-3 py-2">
            <p className="mb-1 flex items-baseline gap-2 text-xs text-muted">
              찾은 곳 {hits.length}개
              <button className="underline" onClick={() => setHits(null)}>
                닫기
              </button>
            </p>
            <ul className="space-y-1.5">
              {hits.map((h) => (
                <li key={h.id} className="text-xs leading-5">
                  <button className="text-left font-medium hover:underline" onClick={() => void preview(h.ref.replace(/^library\//, ""))}>
                    {h.title}
                  </button>
                  <span className="block text-muted">{h.text.replace(/\s+/g, " ").slice(0, 180)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* The permission tidy-up: pick, then one press. */}
        <div className="space-y-2 border-b border-border bg-surface-2/50 px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <label className="flex items-center gap-1.5 text-xs text-muted">
              <input type="checkbox" checked={allPicked} onChange={() => setPicked(allPicked ? new Set() : new Set(items.map((i) => i.id)))} />
              모두
            </label>
            <span className="font-medium">고른 {picked.size}개를</span>
            <button className="btn min-h-8 text-xs" disabled={!picked.size || !!busy} onClick={() => void setVisibility("private")}>
              나만
            </button>
            <button className="btn min-h-8 text-xs" disabled={!picked.size || !!busy} onClick={() => void setVisibility("team")}>
              팀
            </button>
            <button className="btn min-h-8 text-xs" disabled={!picked.size || !!busy || !bulkPeopleReady} onClick={() => void setVisibility("people")}>
              사람 지정
            </button>
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
              {accounts.map((a) => (
                <label key={a} className="flex items-center gap-1">
                  <input type="checkbox" checked={bulkPeople.includes(a)} onChange={() => setBulkPeople((p) => (p.includes(a) ? p.filter((x) => x !== a) : [...p, a]))} />
                  {a}
                </label>
              ))}
              <input className="input min-h-8 w-40 text-xs" value={bulkFree} placeholder={accounts.length ? "다른 이름 (쉼표)" : "볼 사람 이름 (쉼표)"} onChange={(e) => setBulkFree(e.target.value)} />
            </span>
          </div>
          <dl className="grid gap-x-4 gap-y-0.5 text-[11px] leading-5 text-muted sm:grid-cols-3">
            {SCOPES.map((v) => (
              <div key={v}>
                <dt className="inline font-medium text-foreground">{SCOPE[v].label}</dt>
                <dd className="inline"> · {SCOPE[v].what}</dd>
              </div>
            ))}
          </dl>
        </div>

        {!items.length && <p className="px-3 py-4 text-xs text-muted">아직 넣은 자료가 없습니다.</p>}
        <ul className="divide-y divide-border/70">
          {items.map((it) => (
            <li key={it.id}>
              <div className={`flex flex-wrap items-baseline gap-2 px-3 py-2 text-[13px] ${open?.id === it.id ? "bg-surface-2" : ""}`}>
                <input type="checkbox" className="self-center" checked={picked.has(it.id)} onChange={() => toggle(it.id)} aria-label={`${it.title} 고르기`} />
                <button className="min-w-0 flex-1 truncate text-left font-medium hover:underline" onClick={() => void preview(it.id)}>
                  {it.title}
                </button>
                {badge(it)}
                <span className="text-[11px] text-muted">
                  {SOURCE[it.source]} · {it.format} · {it.chars.toLocaleString()}자{it.version > 1 ? ` · ${it.version}판` : ""} · {when(it.updatedAt)}
                </span>
                {removing === it.id ? (
                  <span className="flex items-center gap-1.5 text-xs">
                    지울까요?
                    <button className="text-danger underline" disabled={!!busy} onClick={() => void remove(it.id)}>
                      지우기
                    </button>
                    <button className="text-muted underline" onClick={() => setRemoving(null)}>
                      그만
                    </button>
                  </span>
                ) : (
                  <button className="text-xs text-muted hover:underline" onClick={() => setRemoving(it.id)}>
                    지우기
                  </button>
                )}
              </div>
              {it.warnings.length > 0 && <p className="px-3 pb-1.5 pl-9 text-xs text-warn">주의: {it.warnings.join(" · ")}</p>}
              {open?.id === it.id && (
                <div className="px-3 pb-3 pl-9">
                  <p className="mb-1 text-[11px] text-muted">
                    {it.origin ? `${it.origin} · ` : ""}읽은 방법 {it.method} · 넣은 사람 {it.addedBy}
                  </p>
                  <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded border border-border bg-surface-2 px-3 py-2 font-sans text-xs leading-6">{open.text || "읽은 글이 없습니다."}</pre>
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
