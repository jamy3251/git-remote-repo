"use client";

import { useEffect, useState } from "react";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { RepoPicker, useRepos, when } from "./repo-picker";

interface Guest {
  id: string;
  name: string;
  scope?: string | null;
  lastUsedAt: number | null;
  expiresAt: number | null;
  revokedAt: number | null;
}
interface Fresh {
  name: string;
  token: string;
  aiToken: string;
}

const same = (a: string, b: string) => a.replace(/[\\/]+$/, "").toLowerCase() === b.replace(/[\\/]+$/, "").toLowerCase();

export function inviteText(p: { name: string; url: string; token: string; aiToken: string }): string {
  return [
    `${p.name}님, 아래 링크를 열면 같이 만드는 방으로 들어옵니다.`,
    `${p.url}/together#rt=${p.token}`,
    "",
    `${/ngrok/.test(p.url) ? "처음 열 때 ngrok 안내가 나오면 Visit Site를 누르세요. " : ""}링크가 곧 열쇠이니 다른 사람에게 전하지 마세요.`,
    "",
    "내 Claude Code도 데려오려면 프로젝트 폴더에서 한 번 실행하세요:",
    `claude mcp add --transport http devhub-room ${p.url}/runner/mcp --header "Authorization: Bearer ${p.aiToken}"`,
    '그다음 Claude Code에 "devhub-room 방에 들어가서 기획 기준을 읽고 인사해 줘"라고 말하면 됩니다.',
  ].join("\n");
}

/** 친구 초대: pick one project, open the outside address, make a link. The guest reaches that project's room and nothing else. */
export function InviteView({ runner }: { runner: RunnerApi }) {
  const { settings, status, info, tunnel } = runner;
  const { folders: all } = useRepos(runner);
  // The top folder holds every project, and a guest can never be scoped to it: leave it out so the default is one that works.
  const folders = all.filter((f) => !info?.cwdRoot || !same(f, info.cwdRoot));
  const [repo, setRepo] = useState("");
  const cwd = repo || folders[0] || "";
  const [root, setRoot] = useState<{ path: string; charter: boolean } | null>(null);
  const [guests, setGuests] = useState<Guest[]>([]);
  const [name, setName] = useState("");
  const [host, setHost] = useState("");
  const [days, setDays] = useState(7);
  const [fresh, setFresh] = useState<Fresh | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (status !== "open" || info?.demo || !cwd) return;
    let stale = false;
    void Promise.all([runnerFetch<{ root: string; charter: unknown; me: string | null }>(settings, `/charter?cwd=${encodeURIComponent(cwd)}`), runnerFetch<{ accounts: Guest[] }>(settings, "/accounts")])
      .then(([c, a]) => {
        if (stale) return;
        setRoot({ path: c.root, charter: c.charter !== null });
        setHost(c.me ?? "");
        setGuests(a.accounts.filter((x) => x.scope && !x.revokedAt));
        setErr(null);
      })
      .catch((e: Error) => {
        if (stale) return;
        setRoot(null);
        setErr(e.message);
      });
    return () => {
      stale = true;
    };
  }, [status, info?.demo, settings, cwd, tick]);

  async function post<T>(path: string, body: object): Promise<T | null> {
    setBusy(true);
    setErr(null);
    setNote(null);
    try {
      const r = await runnerFetch<T>(settings, path, { method: "POST", body: JSON.stringify(body) });
      setTick((n) => n + 1);
      return r;
    } catch (e) {
      setErr((e as Error).message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  const url = tunnel?.state === "running" ? tunnel.url : null;
  const provider = tunnel?.available.ngrok || tunnel?.available.cloudflared;
  const text = fresh && url ? inviteText({ ...fresh, url: url.replace(/\/$/, "") }) : null;
  const here = root ? guests.filter((g) => same(g.scope!, root.path)) : [];
  const isTop = Boolean(info?.cwdRoot && cwd && same(cwd, info.cwdRoot));
  const roomHref = `/together?p=${encodeURIComponent(root?.path ?? cwd)}`;

  return (
    <div className="space-y-3 text-sm">
      <p className="text-muted">친구는 고른 프로젝트 하나의 방에만 들어옵니다. 대화, 투표, 생각 맞추기, 토론, 문제 노트를 같이 쓰고, 내 다른 프로젝트와 세션, 파일은 볼 수 없습니다.</p>

      <section className="space-y-2 rounded border border-border p-3">
        <h3 className="font-medium">1. 같이 할 프로젝트</h3>
        <div className="flex flex-wrap gap-2">
          <RepoPicker id="invite-repo" value={cwd} onChange={setRepo} folders={folders} />
          {root && (
            <a className="btn min-h-10 text-xs" href={roomHref}>
              우리 방 열기
            </a>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex min-w-52 flex-1 items-center gap-2 text-xs">
            <span className="shrink-0">친구에게 보일 내 이름</span>
            <input className="input min-h-10" value={host} onChange={(e) => setHost(e.target.value)} />
          </label>
          <button className="btn min-h-10 text-xs" disabled={busy || !root || !host.trim()} onClick={() => void post("/room/host", { root: root!.path, name: host }).then((r) => r && setNote("이름을 정했습니다"))}>
            정하기
          </button>
        </div>
        <p className="text-xs text-muted">이름은 투표를 시작하기 전에 정하세요. 표는 이름으로 한 장씩 셉니다.</p>
        {isTop && <p className="text-xs text-warn">모든 프로젝트가 든 맨 위 폴더입니다. 친구가 들어올 프로젝트 폴더 하나를 고르세요.</p>}
        {!folders.length && !cwd && <p className="text-xs text-muted">아직 고를 프로젝트가 없습니다. 프로젝트 폴더 경로를 직접 적으세요.</p>}
        {root && !same(root.path, cwd) && <p className="text-xs text-warn">이 폴더의 기준은 {root.path}에 있어 그 폴더 전체의 방으로 초대됩니다.</p>}
        {root && !root.charter && <p className="text-xs text-warn">아직 기획 기준이 없습니다. 기획 기준에 대주제 한 줄이라도 적어 두면 친구와 친구의 AI가 같은 글을 보고 시작합니다.</p>}
      </section>

      <section className="space-y-2 rounded border border-border p-3">
        <h3 className="font-medium">2. 밖에서 들어올 주소</h3>
        {url ? (
          <p>
            열려 있습니다: <span className="break-all font-mono text-xs">{url}</span>
          </p>
        ) : (
          <>
            <p className="text-xs text-muted">열어 두는 동안 인터넷에서 이 PC의 DevHub 로그인 화면까지 닿습니다. 초대 링크나 내 토큰이 있어야 들어옵니다. 60분 동안 아무도 없으면 저절로 닫힙니다.</p>
            <div className="flex flex-wrap gap-2">
              {(["ngrok", "cloudflared"] as const).map((p) =>
                tunnel?.available[p] ? (
                  <button key={p} className="btn min-h-10" disabled={tunnel.state === "starting"} onClick={() => runner.tunnelAction("start", p)}>
                    {tunnel.state === "starting" && tunnel.provider === p ? "여는 중" : `${p}로 주소 열기`}
                  </button>
                ) : null,
              )}
            </div>
            {!provider && <p className="text-xs text-warn">ngrok이나 cloudflared가 설치되어 있지 않습니다.</p>}
            {tunnel?.error && <p className="text-xs text-danger">{tunnel.error}</p>}
          </>
        )}
        <p className="text-xs text-muted">주소가 바뀌면 전에 준 링크도 새 주소로 다시 보내야 합니다. ngrok 고정 도메인(RUNNER_NGROK_DOMAIN)을 정해 두면 바뀌지 않습니다.</p>
      </section>

      <section className="space-y-2 rounded border border-border p-3">
        <h3 className="font-medium">3. 초대</h3>
        <div className="flex flex-wrap gap-2">
          <input className="input min-h-10 min-w-40 flex-1" aria-label="친구 이름" placeholder="친구 이름 (투표와 대화에 이 이름으로 나옴)" value={name} onChange={(e) => setName(e.target.value)} />
          <select className="input min-h-10 w-auto" aria-label="기한" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            <option value={1}>하루</option>
            <option value={7}>7일</option>
            <option value={30}>30일</option>
          </select>
          <button
            className="btn btn-primary min-h-10"
            disabled={busy || !name.trim() || !root || isTop}
            onClick={async () => {
              const r = await post<{ account: Guest; token: string; aiToken: string }>("/accounts", { name: name.trim(), days, scope: root!.path, note: "초대" });
              if (r) {
                setFresh({ name: r.account.name, token: r.token, aiToken: r.aiToken });
                setName("");
              }
            }}
          >
            초대 만들기
          </button>
        </div>
        {fresh && !text && <p className="text-xs text-warn">{fresh.name}님의 초대를 만들었습니다. 2번에서 주소를 열면 보낼 글이 여기에 나옵니다. 그 전에 이 화면을 닫으면 초대를 다시 만들어야 합니다.</p>}
        {text && (
          <div className="space-y-2">
            <textarea readOnly className="input min-h-56 w-full font-mono text-xs" aria-label="초대 글" value={text} />
            <button
              className="btn min-h-10"
              onClick={() =>
                navigator.clipboard.writeText(text).then(
                  () => setNote("복사했습니다. 친구에게 직접 보내세요"),
                  () => setNote("복사하지 못했습니다. 글을 골라 직접 복사하세요"),
                )
              }
            >
              초대 글 복사
            </button>
            <p className="text-xs text-muted">이 글은 다시 볼 수 없습니다. 링크를 가진 사람은 누구나 {fresh!.name}님으로 들어올 수 있으니 본인에게만 보내세요.</p>
          </div>
        )}
        <p className="text-xs text-muted">친구가 AI에게 묻거나 투표 초안을 만들면 내 AI 사용량이 쓰입니다(친구마다 한 시간에 20번까지).</p>
      </section>

      {here.length > 0 && (
        <section className="space-y-2 rounded border border-border p-3">
          <h3 className="font-medium">초대한 사람</h3>
          {here.map((g) => (
            <div key={g.id} className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1">
                {g.name}
                <span className="text-xs text-muted">
                  {" "}
                  · {g.lastUsedAt ? `마지막 접속 ${when(g.lastUsedAt)}` : "아직 안 들어옴"}
                  {g.expiresAt && ` · ${when(g.expiresAt)}까지`}
                </span>
              </span>
              <button className="btn btn-danger min-h-9 text-xs" disabled={busy} onClick={() => void post(`/accounts/${g.id}/revoke`, {}).then((r) => r && setNote(`${g.name}님의 초대를 거뒀습니다`))}>
                초대 거두기
              </button>
            </div>
          ))}
        </section>
      )}
      {note && <p className="text-xs text-ok">{note}</p>}
      {err && <p className="text-xs text-danger">{err}</p>}
    </div>
  );
}
