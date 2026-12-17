"use client";

import { useEffect, useState } from "react";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { when } from "./repo-picker";

interface Picked {
  id: string;
  source: "hn" | "geeknews" | "release";
  title: string;
  url: string;
  at: number;
  points?: number;
  comments?: number;
  dep?: string;
  version?: string;
  major?: boolean;
  score: number;
  why: string;
  general: boolean;
}
interface Advisory {
  id: string;
  dep: string;
  ecosystem: string;
  version: string;
  summary: string;
  url: string;
  severity: string | null;
  projects: number;
}
interface Digest {
  at: number;
  items: Picked[];
  advisories: Advisory[];
  sources: Array<{ name: string; ok: boolean; count: number; error: string | null }>;
}
interface Settings {
  keywords: string[];
  mute: string[];
  sources: { hn: boolean; geeknews: boolean; releases: boolean; advisories: boolean };
}
const SOURCE: Record<Picked["source"], string> = { hn: "Hacker News", geeknews: "GeekNews", release: "릴리스" };
const SOURCES: Array<{ id: keyof Settings["sources"]; label: string }> = [
  { id: "advisories", label: "보안 공지(OSV)" },
  { id: "releases", label: "쓰는 라이브러리 새 판" },
  { id: "hn", label: "Hacker News" },
  { id: "geeknews", label: "GeekNews" },
];
const words = (s: string) => [...new Set(s.split(/[,\n]/).map((w) => w.trim()).filter(Boolean))];

/**
 * 오늘 볼 소식: public feeds picked by this PC's projects' dependencies and the user's own words.
 * Nothing about the projects leaves the PC; only package names go to the registry and OSV.
 */
export function NewsView({ runner }: { runner: RunnerApi }) {
  const { settings, status, info } = runner;
  const [off, setOff] = useState(false);
  const [digest, setDigest] = useState<Digest | null>(null);
  const [conf, setConf] = useState<Settings | null>(null);
  const [draft, setDraft] = useState({ keywords: "", mute: "" });
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (status !== "open" || info?.demo) return;
    let stale = false;
    runnerFetch<{ off: boolean; digest: Digest | null; settings: Settings }>(settings, "/news")
      .then((r) => {
        if (stale) return;
        setOff(r.off);
        setDigest(r.digest);
        setConf(r.settings);
        setDraft({ keywords: r.settings.keywords.join(", "), mute: r.settings.mute.join(", ") });
        setErr(null);
      })
      .catch((e: Error) => !stale && setErr(e.message));
    return () => {
      stale = true;
    };
  }, [status, info?.demo, settings]);

  async function refresh() {
    setBusy("fresh");
    setErr(null);
    try {
      const r = await runnerFetch<{ off: boolean; digest: Digest | null }>(settings, "/news?fresh=1");
      setOff(r.off);
      setDigest(r.digest);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function save(patch: Partial<Settings>) {
    setBusy("save");
    setErr(null);
    try {
      const r = await runnerFetch<{ settings: Settings; digest: Digest | null }>(settings, "/news/settings", { method: "POST", body: JSON.stringify(patch) });
      setConf(r.settings);
      if (r.digest) setDigest(r.digest);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  if (info?.demo) return <p className="card px-3 py-6 text-center text-sm text-muted">데모에서는 쓸 수 없습니다.</p>;
  if (status !== "open") return <p className="card px-3 py-6 text-center text-sm text-muted">러너에 연결되면 표시됩니다</p>;
  if (off)
    return (
      <p className="card px-3 py-4 text-[13px] leading-6 text-muted">
        소식이 꺼져 있습니다. 러너를 <code className="font-mono text-xs">DEVHUB_NEWS=off</code> 없이 다시 켜면 켜집니다.
      </p>
    );
  const mine = digest?.items.filter((i) => !i.general) ?? [];
  const general = digest?.items.filter((i) => i.general) ?? [];
  const failed = digest?.sources.filter((s) => !s.ok) ?? [];

  const row = (i: Picked) => (
    <li key={i.id} className="space-y-0.5 px-3 py-2 text-[13px]">
      <a className="hover:underline" href={i.url} target="_blank" rel="noreferrer noopener">
        {i.title}
      </a>
      <p className="text-xs text-muted">
        {i.why} · {SOURCE[i.source]}
        {i.points ? ` · ${i.points}점` : ""}
        {i.major ? " · 메이저 업데이트" : ""} · {when(i.at)}
      </p>
    </li>
  );

  return (
    <div className="space-y-3">
      <section className="card">
        <header className="flex flex-wrap items-baseline gap-2 border-b border-border px-3 py-2.5">
          <h3 className="text-sm font-medium">오늘 볼 소식</h3>
          <span className="text-xs text-muted">{digest ? `${when(digest.at)}에 받음 · 한 시간마다 새로` : "받는 중…"}</span>
          <span className="ml-auto flex gap-1.5">
            <button className="btn min-h-8 text-xs" onClick={() => setOpen((o) => !o)}>
              {open ? "설정 닫기" : "관심어·출처"}
            </button>
            <button className="btn min-h-8 text-xs" disabled={!!busy} onClick={() => void refresh()}>
              {busy === "fresh" ? "받는 중…" : "지금 새로 받기"}
            </button>
          </span>
        </header>

        {digest && digest.advisories.length > 0 && (
          <ul className="space-y-1 border-b border-border px-3 py-2">
            {digest.advisories.map((a) => (
              <li key={`${a.id}-${a.dep}`} className="text-[13px] leading-5">
                <span className="mr-1.5 rounded border border-danger/60 px-1 text-[10px] text-danger">보안</span>
                <a className="hover:underline" href={a.url} target="_blank" rel="noreferrer noopener">
                  {a.dep} {a.version}
                </a>
                <span className="text-muted">
                  {" "}
                  · {a.summary || a.id}
                  {a.severity ? ` · ${a.severity}` : ""} · 프로젝트 {a.projects}곳
                </span>
              </li>
            ))}
          </ul>
        )}

        {digest && !mine.length && <p className="px-3 py-3 text-xs text-muted">오늘은 내 프로젝트와 맞닿는 소식이 없습니다. 관심어를 넣으면 더 고릅니다.</p>}
        <ul className="divide-y divide-border/70">{mine.map(row)}</ul>
        {general.length > 0 && (
          <>
            <p className="border-t border-border px-3 pt-2.5 text-xs text-muted">오늘 많이 본 것</p>
            <ul className="divide-y divide-border/70">{general.map(row)}</ul>
          </>
        )}
        {failed.length > 0 && <p className="border-t border-border/70 px-3 py-2 text-[11px] text-warn">받지 못한 출처: {failed.map((s) => `${s.name}(${s.error ?? "오류"})`).join(", ")}</p>}
      </section>

      {open && conf && (
        <section className="card space-y-3 px-3 py-3">
          <p className="text-xs leading-5 text-muted">
            이 PC 프로젝트의 의존성(package.json·requirements 등)으로 고릅니다. 밖으로 나가는 것은 공개 패키지 이름뿐이고, 프로젝트 이름·경로·코드는 보내지 않습니다.
          </p>
          <label className="flex flex-col gap-1 text-xs text-muted">
            관심어 (쉼표로)
            <input className="input min-h-9 text-sm text-foreground" value={draft.keywords} placeholder="rust, webgpu, 결제" onChange={(e) => setDraft((d) => ({ ...d, keywords: e.target.value }))} />
          </label>
          <label className="flex flex-col gap-1 text-xs text-muted">
            보지 않을 말 (쉼표로)
            <input className="input min-h-9 text-sm text-foreground" value={draft.mute} placeholder="crypto, nft" onChange={(e) => setDraft((d) => ({ ...d, mute: e.target.value }))} />
          </label>
          <div className="flex flex-wrap gap-3 text-[13px]">
            {SOURCES.map((s) => (
              <label key={s.id} className="flex items-center gap-1.5">
                <input type="checkbox" checked={conf.sources[s.id]} disabled={!!busy} onChange={(e) => void save({ sources: { ...conf.sources, [s.id]: e.target.checked } })} />
                {s.label}
              </label>
            ))}
          </div>
          <button className="btn btn-primary min-h-10" disabled={!!busy} onClick={() => void save({ keywords: words(draft.keywords), mute: words(draft.mute) })}>
            {busy === "save" ? "저장하는 중…" : "저장하고 다시 고르기"}
          </button>
        </section>
      )}
      {err && <p className="text-xs text-danger">{err}</p>}
    </div>
  );
}
