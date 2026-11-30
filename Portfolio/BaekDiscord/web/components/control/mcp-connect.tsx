"use client";

import { useEffect, useState } from "react";
import type { TunnelStatus } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";

/**
 * The MCP connector URL for clients that join over the web (claude.ai custom connectors, ChatGPT
 * developer mode). It carries a key of its own that opens only the crew tools, not the runner.
 */
export function McpConnect({ tunnel, runner }: { tunnel: TunnelStatus | null; runner: RunnerApi }) {
  const [path, setPath] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const online = runner.status === "open";

  useEffect(() => {
    if (!online) return;
    runnerFetch<{ path: string | null }>(runner.settings, "/mcp/key")
      .then((r) => setPath(r.path))
      .catch(() => setPath(null));
  }, [online, runner.settings]);

  async function act(route: "/mcp/key" | "/mcp/key/revoke") {
    setBusy(true);
    setErr(null);
    try {
      const r = await runnerFetch<{ path: string | null }>(runner.settings, route, { method: "POST", body: "{}" });
      setPath(r.path);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const url = path && tunnel?.state === "running" && tunnel.url ? `${tunnel.url}${path}` : null;

  async function copy() {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  }

  return (
    <div className="mt-3 border-t border-border pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">웹 AI 연결 (MCP)</span>
        <span className="text-xs text-muted">{path ? "주소 있음" : "주소 없음"}</span>
        <span className="ml-auto flex gap-2">
          <button className="btn min-h-10" disabled={busy || !online} onClick={() => void act("/mcp/key")}>
            {path ? "새 주소로 바꾸기" : "연결 주소 만들기"}
          </button>
          {path && (
            <button className="btn btn-danger min-h-10" disabled={busy || !online} onClick={() => void act("/mcp/key/revoke")}>
              폐기
            </button>
          )}
        </span>
      </div>
      {err && <p className="mt-2 text-xs text-danger">{err}</p>}
      {url ? (
        <div className="mt-2">
          <code className="block break-all font-mono text-xs">{url}</code>
          <button className="btn mt-2 min-h-10" onClick={() => void copy()}>
            {copied ? "복사됨" : "주소 복사"}
          </button>
        </div>
      ) : path ? (
        <p className="mt-2 text-xs text-muted">터널을 열면 여기에 웹에서 쓸 주소가 나옵니다.</p>
      ) : null}
      <p className="mt-2 text-xs text-muted">
        claude.ai 설정의 커넥터(사용자 지정 커넥터 추가)나 ChatGPT 개발자 모드에 이 주소를 넣으면, 그 AI가 작업판을 보고 차례가 온 작업을 맡고 결과를 남깁니다. 이 주소로는 작업반 도구만 열리고 세션 시작이나 다른 설정은 할 수 없습니다.
      </p>
      {path && <p className="mt-1 text-xs text-warn">주소에 키가 들어 있습니다. 공유하지 말고, 새어 나갔으면 바꾸거나 폐기하세요. 터널을 닫으면 주소도 열리지 않습니다.</p>}
    </div>
  );
}
