"use client";

import { useEffect, useRef, useState } from "react";
import type { TunnelStatus } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";

interface CheckResult {
  ok: boolean;
  step?: "key" | "tunnel" | "outside";
  error?: string;
  tools?: number;
  ms?: number;
  provider?: string;
  /** The address is not fixed: it changes when the tunnel opens again. */
  changes?: boolean;
}

interface LoginView {
  connections: Array<{ id: string; name: string; at: number; by: string; lastUsedAt: number | null }>;
  pending: Array<{ id: string; name: string; code: string; at: number }>;
}

const GUIDES: Array<{ id: string; label: string; steps: string[] }> = [
  {
    id: "claude",
    label: "claude.ai",
    steps: ["설정 → 커넥터 → 사용자 지정 커넥터 추가", "이름: DevHub, 원격 MCP 서버 URL: 복사한 주소 붙여 넣기 → 추가", "새 대화의 + (도구) 메뉴에서 DevHub를 켜고 \"DevHub에서 열린 코드 보여 줘\"라고 말해 보세요"],
  },
  {
    id: "chatgpt",
    label: "ChatGPT",
    steps: ["설정 → 앱과 커넥터 → 고급 설정에서 개발자 모드 켜기", "만들기 → 이름: DevHub, MCP 서버 URL: 복사한 주소, 인증: 로그인 주소면 OAuth, 키 주소면 없음 → 만들기", "대화에서 + → 개발자 모드 → DevHub를 고르고 도구를 써 달라고 말해 보세요"],
  },
  {
    id: "other",
    label: "다른 도구",
    steps: ["Cursor·Claude Desktop·Gemini CLI는 원격 MCP(Streamable HTTP) 주소로 이 주소를 넣거나, 같은 PC라면 devhubctl mcp(stdio)를 쓰세요"],
  },
];

/**
 * The MCP connector for web AIs (claude.ai custom connectors, ChatGPT developer mode). "연결 준비" does every step
 * a person used to do by hand: the key, the tunnel, a call from outside like the web AI would make, and the copy.
 * The address carries a key of its own that opens only the crew tools, not the runner.
 */
export function McpConnect({ tunnel, runner }: { tunnel: TunnelStatus | null; runner: RunnerApi }) {
  const [path, setPath] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [check, setCheck] = useState<CheckResult | null>(null);
  const [reg, setReg] = useState<{ registered: { base: string; at: number } | null; same: boolean } | null>(null);
  const [guide, setGuide] = useState("claude");
  const [login, setLogin] = useState<LoginView | null>(null);
  const [loginCopied, setLoginCopied] = useState(false);
  const online = runner.status === "open";
  const tunnelRef = useRef(tunnel);
  useEffect(() => {
    tunnelRef.current = tunnel;
  }, [tunnel]);
  /** Read fresh on every call: the tunnel changes while prepare() waits. */
  const live = (): TunnelStatus | null => tunnelRef.current;

  useEffect(() => {
    if (!online) return;
    runnerFetch<{ path: string | null }>(runner.settings, "/mcp/key")
      .then((r) => setPath(r.path))
      .catch(() => setPath(null));
    runnerFetch<NonNullable<typeof reg>>(runner.settings, "/mcp/registered")
      .then(setReg)
      .catch(() => setReg(null));
    runnerFetch<LoginView>(runner.settings, "/oauth/connections")
      .then(setLogin)
      .catch(() => setLogin(null));
  }, [online, runner.settings, tunnel?.url, runner.rev.webcode]);

  async function act(route: "/mcp/key" | "/mcp/key/revoke") {
    setBusy("key");
    setErr(null);
    try {
      const r = await runnerFetch<{ path: string | null }>(runner.settings, route, { method: "POST", body: "{}" });
      setPath(r.path);
      setCheck(null);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const url = path && tunnel?.state === "running" && tunnel.url ? `${tunnel.url}${path}` : null;
  /** The login address carries no key: the web AI asks to come in and the person approves here or on the phone. */
  const loginUrl = tunnel?.state === "running" && tunnel.url ? `${tunnel.url}/runner/mcp/o` : null;

  async function loginAct(route: "/oauth/approve" | "/oauth/deny" | "/oauth/revoke", id: string) {
    setErr(null);
    try {
      setLogin(await runnerFetch<LoginView>(runner.settings, route, { method: "POST", body: JSON.stringify({ id }) }));
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  }

  /** Key, tunnel, a call from outside, copy: in one press. */
  async function prepare() {
    setBusy("prepare");
    setErr(null);
    setCheck(null);
    try {
      let p = path;
      if (!p) {
        p = (await runnerFetch<{ path: string | null }>(runner.settings, "/mcp/key", { method: "POST", body: "{}" })).path;
        setPath(p);
      }
      if (live()?.state !== "running") {
        runner.tunnelAction("start");
        const until = Date.now() + 60_000;
        while (Date.now() < until && live()?.state !== "running") {
          if (live()?.state === "error" && Date.now() > until - 50_000) break;
          await new Promise((r) => setTimeout(r, 1000));
        }
        if (live()?.state !== "running") throw new Error(live()?.error || "터널을 열지 못했습니다. 원격 접속에서 ngrok이나 cloudflared로 직접 열어 보세요");
      }
      const c = await runnerFetch<CheckResult>(runner.settings, "/mcp/key/check", { method: "POST", body: "{}" });
      setCheck(c);
      const base = live()?.url;
      if (c.ok && p && base) await copy(`${base}${p}`);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function verify() {
    setBusy("check");
    setErr(null);
    try {
      setCheck(await runnerFetch<CheckResult>(runner.settings, "/mcp/key/check", { method: "POST", body: "{}" }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const steps = GUIDES.find((g) => g.id === guide)?.steps ?? [];

  return (
    <div className="mt-3 space-y-2.5 border-t border-border pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">웹 AI 연결 (커넥터)</span>
        {reg?.registered && <span className={`text-xs ${reg.same ? "text-ok" : "text-warn"}`}>{reg.same ? "웹 AI가 이 주소로 들어옴" : "주소가 바뀜: 다시 등록하세요"}</span>}
        <span className="ml-auto flex flex-wrap gap-2">
          <button className="btn btn-primary min-h-10" disabled={busy !== null || !online} onClick={() => void prepare()}>
            {busy === "prepare" ? "준비하는 중" : "연결 준비"}
          </button>
          {path && (
            <button className="btn min-h-10" disabled={busy !== null || !online} onClick={() => void act("/mcp/key")}>
              새 주소로 바꾸기
            </button>
          )}
          {path && (
            <button className="btn btn-danger min-h-10" disabled={busy !== null || !online} onClick={() => void act("/mcp/key/revoke")}>
              폐기
            </button>
          )}
        </span>
      </div>
      <p className="text-xs text-muted">연결 준비는 주소 만들기, 터널 열기, 웹 AI처럼 밖에서 불러 보기, 주소 복사를 한 번에 합니다.</p>
      {err && <p className="text-xs text-danger">{err}</p>}

      {check && (
        <p className={`text-xs ${check.ok ? "text-ok" : "text-danger"}`}>
          {check.ok ? `밖에서 열림: 도구 ${check.tools}개, ${((check.ms ?? 0) / 1000).toFixed(1)}초${copied ? " · 주소를 복사했습니다" : ""}` : check.error}
        </p>
      )}
      {check?.ok && check.changes && <p className="text-xs text-warn">이 터널 주소는 다시 열 때마다 바뀝니다. 바뀌면 부탁함에 다시 등록하라는 부탁이 올라옵니다. 한 번 등록으로 계속 쓰려면 ngrok 고정 도메인(RUNNER_NGROK_DOMAIN)을 쓰세요.</p>}

      {url && (
        <div className="space-y-1.5">
          <code className="block break-all rounded border border-border bg-surface-2 px-2 py-1.5 font-mono text-xs">{url}</code>
          <div className="flex flex-wrap gap-2">
            <button className="btn min-h-10" onClick={() => void copy(url)}>
              {copied ? "복사됨" : "주소 복사"}
            </button>
            <button className="btn min-h-10" disabled={busy !== null} onClick={() => void verify()}>
              {busy === "check" ? "확인하는 중" : "밖에서 불러 보기"}
            </button>
          </div>
        </div>
      )}

      {login && login.pending.length > 0 && (
        <div className="space-y-1.5 rounded border border-warn p-2.5">
          {login.pending.map((p) => (
            <div key={p.id} className="flex flex-wrap items-center gap-2 text-xs">
              <span>
                <b>{p.name}</b>이(가) 로그인을 요청합니다 · 확인 코드 <span className="font-mono font-semibold">{p.code}</span>
              </span>
              <span className="ml-auto flex gap-2">
                <button className="btn btn-primary min-h-9" onClick={() => void loginAct("/oauth/approve", p.id)}>
                  승인
                </button>
                <button className="btn min-h-9" onClick={() => void loginAct("/oauth/deny", p.id)}>
                  거절
                </button>
              </span>
            </div>
          ))}
          <p className="text-xs text-muted">브라우저에 뜬 코드와 같을 때만 승인하세요. 내가 하지 않은 요청이면 거절하세요.</p>
        </div>
      )}

      {loginUrl && (
        <div className="space-y-1.5">
          <p className="text-xs">
            <span className="font-medium">로그인 주소</span> <span className="text-muted">· 주소에 키가 없습니다. 웹 AI에 넣으면 로그인 창이 뜨고, 여기나 메신저에서 승인하면 연결됩니다.</span>
          </p>
          <code className="block break-all rounded border border-border bg-surface-2 px-2 py-1.5 font-mono text-xs">{loginUrl}</code>
          <button
            className="btn min-h-10"
            onClick={() =>
              void navigator.clipboard
                .writeText(loginUrl)
                .then(() => {
                  setLoginCopied(true);
                  setTimeout(() => setLoginCopied(false), 1500);
                })
                .catch(() => {})
            }
          >
            {loginCopied ? "복사됨" : "로그인 주소 복사"}
          </button>
        </div>
      )}

      {login && login.connections.length > 0 && (
        <ul className="space-y-1 text-xs">
          {login.connections.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-2">
              <span>
                <b>{c.name}</b> 로그인으로 연결됨 · {new Date(c.at).toLocaleDateString()} {c.by}에서 승인{c.lastUsedAt ? ` · 마지막 사용 ${new Date(c.lastUsedAt).toLocaleString()}` : ""}
              </span>
              <button className="btn btn-danger ml-auto min-h-8" onClick={() => void loginAct("/oauth/revoke", c.id)}>
                끊기
              </button>
            </li>
          ))}
        </ul>
      )}

      {(path || loginUrl) && (
        <div className="rounded border border-border p-2.5">
          <div className="flex flex-wrap gap-1">
            {GUIDES.map((g) => (
              <button key={g.id} className={`btn min-h-8 text-xs ${guide === g.id ? "border-accent text-accent" : ""}`} onClick={() => setGuide(g.id)}>
                {g.label}
              </button>
            ))}
          </div>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-xs leading-5">
            {steps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
          <p className="mt-2 text-xs text-muted">메뉴 이름은 서비스가 바꿀 수 있습니다. 못 찾으면 그 서비스 설정에서 「커넥터」나 「MCP」를 찾으세요.</p>
        </div>
      )}

      <p className="text-xs text-muted">
        연결되면 웹 AI가 이 프로젝트의 인계 기록과 다른 AI의 대화를 읽고(devhub_resume), 멈출 때 기록을 남기고(devhub_handoff), 필요한 것을 부탁합니다(devhub_ask). 코드는 + → 웹 AI와 같이 일하기에서 연 프로젝트만 읽고, 고침은 사람이 적용합니다. 세션 시작이나 설정은 할 수 없습니다.
      </p>
      {path && <p className="text-xs text-warn">주소에 키가 들어 있습니다. 공유하지 말고, 새어 나갔으면 바꾸거나 폐기하세요. 터널을 닫으면 주소도 열리지 않습니다.</p>}
    </div>
  );
}
