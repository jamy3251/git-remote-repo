"use client";

import { useEffect, useState } from "react";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { RepoPicker, useRepos, when } from "./repo-picker";

type Verdict = "verified" | "altered" | "bad" | "none";
interface Check {
  ok: boolean | null;
  text: string;
}
interface CommitIdentity {
  sha: string;
  subject: string;
  at: number;
  gitAuthor: string;
  verdict: Verdict;
  by: string | null;
  author: string | null;
  kind: string | null;
  report: string | null;
  key: { keyId: string; owner: string; label: string; firstSeen: { sha: string; author: string } | null } | null;
  checks: Check[];
}
interface Key {
  keyId: string;
  owner: string;
  label: string;
  addedAt: number;
  mine: boolean;
}
interface Identity {
  keyId: string;
  published: Key | null;
  keys: Key[];
  commits: CommitIdentity[];
}
interface Me {
  name: string;
  label: string;
  owner: boolean;
}

const VERDICT: Record<Verdict, { label: string; cls: string }> = {
  verified: { label: "확인됨", cls: "border-ok/60 text-ok" },
  altered: { label: "서명 뒤 바뀜", cls: "border-danger/60 text-danger" },
  bad: { label: "믿을 수 없음", cls: "border-danger/60 text-danger" },
  none: { label: "도장 없음", cls: "border-border text-muted" },
};
const MARK = (ok: boolean | null) => (ok === true ? "맞음" : ok === false ? "문제" : "참고");

/**
 * 신원 확인: who I am to this runner, this PC's signing key, and for each commit whose PC signed it,
 * who (which person or AI) wrote it, and whether it is still what was signed.
 */
export function IdentityView({ runner }: { runner: RunnerApi }) {
  const { settings, status, info } = runner;
  const { folders } = useRepos(runner);
  const [repo, setRepo] = useState("");
  const cwd = repo || folders[0] || "";
  const [data, setData] = useState<Identity | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [rev, setRev] = useState("");
  const [one, setOne] = useState<CommitIdentity | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (status !== "open" || info?.demo || !cwd) return;
    let stale = false;
    void Promise.all([runnerFetch<Identity>(settings, `/identity?cwd=${encodeURIComponent(cwd)}`), runnerFetch<{ me: Me }>(settings, "/me")])
      .then(([d, m]) => {
        if (stale) return;
        setData(d);
        setMe(m.me);
        setErr(null);
      })
      .catch((e: Error) => !stale && setErr(e.message));
    return () => {
      stale = true;
    };
  }, [status, info?.demo, settings, cwd, tick]);

  async function publish() {
    setBusy(true);
    try {
      const r = await runnerFetch<{ note: string }>(settings, "/identity/publish", { method: "POST", body: JSON.stringify({ root: cwd, label }) });
      setNote(r.note);
      setErr(null);
      setTick((n) => n + 1);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function check() {
    setBusy(true);
    try {
      const r = await runnerFetch<{ commit: CommitIdentity }>(settings, `/identity/verify?cwd=${encodeURIComponent(cwd)}&commit=${encodeURIComponent(rev.trim() || "HEAD")}`);
      setOne(r.commit);
      setErr(null);
    } catch (e) {
      setOne(null);
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (info?.demo) return <p className="card px-3 py-6 text-center text-sm text-muted">데모에서는 신원 확인을 쓸 수 없습니다.</p>;
  if (status !== "open") return <p className="card px-3 py-6 text-center text-sm text-muted">러너에 연결되면 표시됩니다</p>;

  const detail = (c: CommitIdentity) => (
    <div className="space-y-1 px-3 pb-2.5 text-xs">
      {c.by && (
        <p className="text-muted">
          커밋한 사람 {c.by} · {c.kind === "human" ? "사람이 쓴 변경" : "AI가 쓴 변경"} {c.author}
          {c.report ? ` · 보고서 ${c.report}` : ""}
        </p>
      )}
      {c.key && (
        <p className="text-muted">
          키 <span className="font-mono">{c.key.keyId}</span> · {c.key.owner}
          {c.key.label ? ` (${c.key.label})` : ""}
          {c.key.firstSeen ? ` · 저장소에 처음 올린 커밋 ${c.key.firstSeen.sha} (${c.key.firstSeen.author})` : " · 아직 커밋되지 않은 키"}
        </p>
      )}
      <ul className="space-y-0.5">
        {c.checks.map((k, i) => (
          <li key={i} className={k.ok === false ? "text-danger" : k.ok === true ? "" : "text-muted"}>
            <span className="mr-1.5 inline-block w-8 text-[10px]">{MARK(k.ok)}</span>
            {k.text}
          </li>
        ))}
      </ul>
    </div>
  );

  return (
    <div className="space-y-3">
      <section className="card space-y-2 px-3 py-3">
        <RepoPicker id="identity-repo" value={cwd} onChange={setRepo} folders={folders} />
        {me && (
          <p className="text-[13px]">
            지금 접속한 사람: <span className="font-medium">{me.name}</span>
            <span className="text-muted"> · {me.owner ? "이 PC의 주인(러너 토큰)" : `계정 · ${me.label} 단계`}</span>
          </p>
        )}
        {err && <p className="text-xs text-danger">{err}</p>}
      </section>

      {data && (
        <section className="card">
          <header className="border-b border-border px-3 py-2.5">
            <h3 className="text-sm font-medium">이 PC의 서명 키</h3>
            <p className="mt-0.5 text-xs leading-5 text-muted">
              변경 보고서로 커밋할 때 이 키로 도장을 찍습니다. 비밀 쪽은 이 PC 밖으로 나가지 않고, 공개 쪽을 저장소(.devhub/keys)에 올려 커밋하면 팀원 PC에서 내 도장을 확인할 수 있습니다.
            </p>
          </header>
          <div className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-[13px]">
            <span className="font-mono">{data.keyId}</span>
            {data.published ? (
              <span className="text-xs text-muted">
                저장소에 올림 · {data.published.owner}
                {data.published.label ? ` (${data.published.label})` : ""} · {when(data.published.addedAt)}
              </span>
            ) : (
              <>
                <input className="input min-h-9 w-40 text-sm" value={label} placeholder="PC 이름 (예: 집 PC)" onChange={(e) => setLabel(e.target.value)} />
                <button className="btn btn-primary min-h-9 text-xs" disabled={busy || !me?.owner} onClick={() => void publish()}>
                  저장소에 올리기
                </button>
                {!me?.owner && <span className="text-xs text-muted">PC 주인만 올릴 수 있습니다</span>}
              </>
            )}
          </div>
          {note && <p className="px-3 pb-2 text-xs text-warn">{note}</p>}
          {data.keys.filter((k) => !k.mine).length > 0 && (
            <ul className="border-t border-border px-3 py-2 text-xs text-muted">
              {data.keys
                .filter((k) => !k.mine)
                .map((k) => (
                  <li key={k.keyId}>
                    <span className="font-mono">{k.keyId}</span> · {k.owner}
                    {k.label ? ` (${k.label})` : ""} · {when(k.addedAt)}
                  </li>
                ))}
            </ul>
          )}
        </section>
      )}

      <section className="card">
        <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5">
          <h3 className="text-sm font-medium">커밋 확인</h3>
          <input className="input min-h-9 w-44 font-mono text-sm" value={rev} placeholder="커밋 (비우면 HEAD)" onChange={(e) => setRev(e.target.value)} />
          <button className="btn min-h-9 text-xs" disabled={busy || !cwd} onClick={() => void check()}>
            확인
          </button>
        </header>
        {one && (
          <div className="border-b border-border pt-2">
            <p className="flex flex-wrap items-baseline gap-2 px-3 pb-1 text-[13px]">
              <span className={`rounded border px-1 text-[10px] ${VERDICT[one.verdict].cls}`}>{VERDICT[one.verdict].label}</span>
              <span className="font-mono text-xs">{one.sha.slice(0, 10)}</span>
              {one.subject}
            </p>
            {detail(one)}
          </div>
        )}
        <ul className="divide-y divide-border/70">
          {(data?.commits ?? []).map((c) => (
            <li key={c.sha}>
              <button className="flex w-full flex-wrap items-baseline gap-2 px-3 py-2 text-left text-[13px] hover:bg-surface-2" onClick={() => setOpen(open === c.sha ? null : c.sha)}>
                <span className={`rounded border px-1 text-[10px] ${VERDICT[c.verdict].cls}`}>{VERDICT[c.verdict].label}</span>
                <span className="font-mono text-xs text-muted">{c.sha.slice(0, 8)}</span>
                <span className="min-w-0 flex-1 truncate">{c.subject}</span>
                <span className="text-[11px] text-muted">
                  {c.by ?? c.gitAuthor} · {when(c.at)}
                </span>
              </button>
              {open === c.sha && detail(c)}
            </li>
          ))}
        </ul>
        {data && !data.commits.length && <p className="px-3 py-3 text-xs text-muted">이 폴더에는 커밋이 없습니다.</p>}
      </section>
    </div>
  );
}
