"use client";

import { useCallback, useEffect, useState } from "react";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { RepoPicker, useRepos, when } from "./repo-picker";

type Level = "read" | "input" | "run" | "admin";
interface Account {
  id: string;
  name: string;
  level: Level;
  note: string;
  createdAt: number;
  createdBy: string;
  lastUsedAt: number | null;
  expiresAt: number | null;
  revokedAt: number | null;
  prefix: string;
  scope?: string | null;
}
type ShareKind = "report" | "briefing" | "team-now" | "wiki" | "handoff";
interface Share {
  id: string;
  kind: ShareKind;
  root: string;
  ref: string;
  title: string;
  createdBy: string;
  createdAt: number;
  expiresAt: number;
  revokedAt: number | null;
  views: number;
  lastViewedAt: number | null;
}
interface Me {
  name: string;
  level: Level;
  label: string;
  owner: boolean;
}

const LEVEL: Record<Level, { label: string; what: string }> = {
  read: { label: "보기", what: "화면과 기록을 보기만" },
  input: { label: "입력", what: "보기 + 세션에 입력·보고서 동의·관제 대화" },
  run: { label: "실행", what: "입력 + 세션 시작·맡겨 두기·작업반·커밋" },
  admin: { label: "관리", what: "모두 + 계정·공유·알림·팀 명단" },
};
const KIND: Record<ShareKind, { label: string; ref: string | null }> = {
  "team-now": { label: "팀은 지금", ref: null },
  wiki: { label: "안내 페이지", ref: null },
  report: { label: "변경 보고서", ref: "보고서 id (r-...)" },
  handoff: { label: "인계 기록", ref: "인계 기록 파일 이름(.md 없이)" },
  briefing: { label: "팀원 아침 브리핑", ref: "팀원 id" },
};

async function copy(text: string, done: (msg: string) => void) {
  try {
    await navigator.clipboard.writeText(text);
    done("복사했습니다");
  } catch {
    done("복사하지 못했습니다. 직접 골라 복사하세요");
  }
}

/**
 * 계정과 공유: a token per person with a level (who did what is recorded under their name), and read-only
 * links that expire, for someone who should see one page without an account.
 */
export function AccessView({ runner }: { runner: RunnerApi }) {
  const { settings, status, info } = runner;
  const { folders } = useRepos(runner);
  const [repo, setRepo] = useState("");
  const cwd = repo || folders[0] || "";
  const [me, setMe] = useState<Me | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [shares, setShares] = useState<Share[]>([]);
  const [form, setForm] = useState({ name: "", level: "read" as Level, days: "90", note: "" });
  const [fresh, setFresh] = useState<{ name: string; token: string } | null>(null);
  const [share, setShare] = useState({ kind: "team-now" as ShareKind, ref: "", title: "", hours: "72" });
  const [link, setLink] = useState<{ url: string; expiresAt: number } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  // When the list was read: expiry is judged against it, not against a clock read during render.
  const [now, setNow] = useState(0);
  const reload = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    if (status !== "open" || info?.demo) return;
    let stale = false;
    void Promise.all([
      runnerFetch<{ me: Me }>(settings, "/me"),
      runnerFetch<{ accounts: Account[] }>(settings, "/accounts").catch(() => ({ accounts: [] as Account[] })),
      cwd ? runnerFetch<{ shares: Share[] }>(settings, `/shares?cwd=${encodeURIComponent(cwd)}`).catch(() => ({ shares: [] as Share[] })) : Promise.resolve({ shares: [] as Share[] }),
    ])
      .then(([m, a, s]) => {
        if (stale) return;
        setMe(m.me);
        setAccounts(a.accounts);
        setShares(s.shares);
        setNow(Date.now());
        setErr(null);
      })
      .catch((e: Error) => !stale && setErr(e.message));
    return () => {
      stale = true;
    };
  }, [status, info?.demo, settings, cwd, tick]);

  async function run(key: string, path: string, body: unknown, after?: (r: unknown) => void) {
    setBusy(key);
    setErr(null);
    try {
      const r = await runnerFetch<unknown>(settings, path, { method: "POST", body: JSON.stringify(body) });
      after?.(r);
      reload();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  if (info?.demo) return <p className="card px-3 py-6 text-center text-sm text-muted">데모에서는 계정을 만들 수 없습니다.</p>;
  if (status !== "open") return <p className="card px-3 py-6 text-center text-sm text-muted">러너에 연결되면 표시됩니다</p>;
  const admin = me?.level === "admin";
  // Guests have their own screen (친구 초대); their access is fixed, not a level.
  const live = accounts.filter((a) => !a.revokedAt && !a.scope);
  const gone = accounts.filter((a) => a.revokedAt);

  return (
    <div className="space-y-3">
      <section className="card space-y-1 px-3 py-3 text-[13px]">
        <p>
          지금 접속: <span className="font-medium">{me?.name ?? "…"}</span>
          <span className="text-muted"> · {me ? (me.owner ? "러너 주인(러너 토큰)" : `${me.label} 단계 계정`) : ""}</span>
        </p>
        <p className="text-xs leading-5 text-muted">
          사람마다 토큰을 따로 주면 누가 무엇을 했는지가 그 사람 이름으로 남고, 단계에 맞지 않는 일은 러너가 거절합니다. 러너 토큰은 주인만 씁니다.
        </p>
      </section>

      {admin && (
        <section className="card space-y-3 px-3 py-3">
          <h3 className="text-sm font-medium">계정 만들기</h3>
          <div className="grid gap-2 sm:grid-cols-4">
            <label className="flex flex-col gap-1 text-xs text-muted">
              이름 (팀 명단·git 이름과 같게)
              <input className="input min-h-9 text-sm text-foreground" value={form.name} placeholder="예) 민수" onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} />
            </label>
            <label className="flex flex-col gap-1 text-xs text-muted">
              단계
              <select className="input min-h-9 text-sm text-foreground" value={form.level} onChange={(e) => setForm((f) => ({ ...f, level: e.target.value as Level }))}>
                {(Object.keys(LEVEL) as Level[]).map((l) => (
                  <option key={l} value={l}>
                    {LEVEL[l].label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-muted">
              유효 기간(일, 비우면 무기한)
              <input className="input min-h-9 text-sm text-foreground" value={form.days} inputMode="numeric" onChange={(e) => setForm((f) => ({ ...f, days: e.target.value.replace(/\D/g, "") }))} />
            </label>
            <label className="flex flex-col gap-1 text-xs text-muted">
              메모
              <input className="input min-h-9 text-sm text-foreground" value={form.note} placeholder="예) 노트북용" onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} />
            </label>
          </div>
          <p className="text-xs text-muted">{LEVEL[form.level].label}: {LEVEL[form.level].what}</p>
          <button
            className="btn btn-primary min-h-10"
            disabled={!!busy || !form.name.trim()}
            onClick={() =>
              void run("create", "/accounts", { name: form.name.trim(), level: form.level, days: form.days ? Number(form.days) : undefined, note: form.note.trim() || undefined }, (r) => {
                const x = r as { token: string; account: Account };
                setFresh({ name: x.account.name, token: x.token });
                setForm((f) => ({ ...f, name: "", note: "" }));
              })
            }
          >
            {busy === "create" ? "만드는 중…" : "토큰 만들기"}
          </button>
          {fresh && (
            <div className="space-y-2 rounded border border-warn/60 px-3 py-2">
              <p className="text-xs text-warn">{fresh.name}님의 토큰입니다. 이 화면을 닫으면 다시 볼 수 없습니다. 본인에게 직접 전하세요.</p>
              <div className="flex flex-wrap items-center gap-2">
                <code className="min-w-0 flex-1 break-all font-mono text-xs">{fresh.token}</code>
                <button className="btn min-h-8 text-xs" onClick={() => void copy(fresh.token, setNote)}>
                  복사
                </button>
                <button className="btn min-h-8 text-xs" onClick={() => setFresh(null)}>
                  전했음, 닫기
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {admin && (
        <section className="card">
          <header className="flex flex-wrap items-baseline gap-2 border-b border-border px-3 py-2.5">
            <h3 className="text-sm font-medium">
              계정 <span className="text-muted">{live.length}개</span>
            </h3>
            <span className="text-xs text-muted">단계를 바꾸면 다음 요청부터 바로 적용됩니다.</span>
          </header>
          {!live.length && <p className="px-3 py-3 text-xs text-muted">아직 계정이 없습니다. 지금은 러너 토큰 하나로만 들어옵니다.</p>}
          <ul className="divide-y divide-border/70">
            {live.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-[13px]">
                <span className="font-medium">{a.name}</span>
                <span className="font-mono text-[11px] text-muted">{a.prefix}…</span>
                <select className="input min-h-8 text-xs" value={a.level} disabled={!!busy} onChange={(e) => void run(`lv-${a.id}`, `/accounts/${a.id}/level`, { level: e.target.value })}>
                  {(Object.keys(LEVEL) as Level[]).map((l) => (
                    <option key={l} value={l}>
                      {LEVEL[l].label}
                    </option>
                  ))}
                </select>
                <span className="text-xs text-muted">
                  {a.note ? `${a.note} · ` : ""}
                  {a.lastUsedAt ? `마지막 사용 ${when(a.lastUsedAt)}` : "아직 안 씀"}
                  {a.expiresAt ? ` · ${when(a.expiresAt)}까지` : ""}
                </span>
                <button className="btn ml-auto min-h-8 text-xs" disabled={!!busy} onClick={() => void run(`rv-${a.id}`, `/accounts/${a.id}/revoke`, {})}>
                  거둬들이기
                </button>
              </li>
            ))}
          </ul>
          {gone.length > 0 && (
            <p className="border-t border-border/70 px-3 py-2 text-[11px] text-muted">
              거둬들인 계정: {gone.map((a) => a.name).join(", ")}
              {" · "}
              {gone.map((a) => (
                <button key={a.id} className="underline" disabled={!!busy} onClick={() => void run(`rm-${a.id}`, `/accounts/${a.id}/remove`, {})}>
                  {a.name} 지우기{" "}
                </button>
              ))}
            </p>
          )}
        </section>
      )}

      <section className="card space-y-3 px-3 py-3">
        <h3 className="text-sm font-medium">읽기 전용 공유 링크</h3>
        <p className="text-xs leading-5 text-muted">계정 없이 한 페이지만 보여 줄 때. 링크를 연 사람은 그 페이지만 읽을 수 있고, 만료되거나 거둬들이면 더 열리지 않습니다. 터널이 열려 있어야 밖에서 열립니다.</p>
        <div className="flex flex-wrap items-center gap-2">
          <RepoPicker id="access-repo" value={cwd} onChange={setRepo} folders={folders} />
        </div>
        <div className="grid gap-2 sm:grid-cols-4">
          <label className="flex flex-col gap-1 text-xs text-muted">
            무엇을
            <select className="input min-h-9 text-sm text-foreground" value={share.kind} onChange={(e) => setShare((s) => ({ ...s, kind: e.target.value as ShareKind, ref: "" }))}>
              {(Object.keys(KIND) as ShareKind[]).map((k) => (
                <option key={k} value={k}>
                  {KIND[k].label}
                </option>
              ))}
            </select>
          </label>
          {KIND[share.kind].ref && (
            <label className="flex flex-col gap-1 text-xs text-muted">
              {KIND[share.kind].ref}
              <input className="input min-h-9 font-mono text-xs text-foreground" value={share.ref} onChange={(e) => setShare((s) => ({ ...s, ref: e.target.value }))} />
            </label>
          )}
          <label className="flex flex-col gap-1 text-xs text-muted">
            제목 (선택)
            <input className="input min-h-9 text-sm text-foreground" value={share.title} onChange={(e) => setShare((s) => ({ ...s, title: e.target.value }))} />
          </label>
          <label className="flex flex-col gap-1 text-xs text-muted">
            몇 시간 동안 (최대 30일)
            <input className="input min-h-9 text-sm text-foreground" value={share.hours} inputMode="numeric" onChange={(e) => setShare((s) => ({ ...s, hours: e.target.value.replace(/\D/g, "") }))} />
          </label>
        </div>
        <button
          className="btn min-h-10"
          disabled={!!busy || !cwd || (!!KIND[share.kind].ref && !share.ref.trim())}
          onClick={() =>
            void run("share", "/shares", { root: cwd, kind: share.kind, ref: share.ref.trim() || undefined, title: share.title.trim() || undefined, hours: share.hours ? Number(share.hours) : undefined }, (r) => {
              const x = r as { path: string; share: Share };
              setLink({ url: new URL(x.path, settings.url).toString(), expiresAt: x.share.expiresAt });
            })
          }
        >
          {busy === "share" ? "만드는 중…" : "링크 만들기"}
        </button>
        {link && (
          <div className="flex flex-wrap items-center gap-2 rounded border border-border px-3 py-2">
            <code className="min-w-0 flex-1 break-all font-mono text-xs">{link.url}</code>
            <span className="text-[11px] text-muted">{when(link.expiresAt)}까지</span>
            <button className="btn min-h-8 text-xs" onClick={() => void copy(link.url, setNote)}>
              복사
            </button>
          </div>
        )}
        {shares.length > 0 && (
          <ul className="divide-y divide-border/70 border-t border-border/70">
            {shares.map((s) => {
              const dead = !!s.revokedAt || s.expiresAt < now;
              return (
                <li key={s.id} className={`flex flex-wrap items-baseline gap-2 py-2 text-[13px] ${dead ? "text-muted" : ""}`}>
                  <span>{s.title || KIND[s.kind].label}</span>
                  <span className="text-xs text-muted">
                    {KIND[s.kind].label} · {s.createdBy} · 열람 {s.views}번{s.lastViewedAt ? ` (마지막 ${when(s.lastViewedAt)})` : ""} · {s.revokedAt ? "거둬들임" : s.expiresAt < now ? "만료" : `${when(s.expiresAt)}까지`}
                  </span>
                  {!dead && (
                    <button className="btn ml-auto min-h-8 text-xs" disabled={!!busy} onClick={() => void run(`sr-${s.id}`, `/shares/${s.id}/revoke`, {})}>
                      거둬들이기
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
      {note && <p className="text-xs text-muted">{note}</p>}
      {err && <p className="text-xs text-danger">{err}</p>}
    </div>
  );
}
