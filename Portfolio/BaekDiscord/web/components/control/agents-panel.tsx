"use client";

import { useEffect, useState } from "react";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { fmtTime } from "./labels";

interface AgentKey {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
  uses: number;
}
interface Task {
  id: string;
  agent: string;
  state: string;
  request: string;
  reply: string | null;
  sessions: Array<{ id: string; name: string; done: boolean }>;
  createdAt: number;
  callbackResult: string | null;
}

const STATE: Record<string, string> = { submitted: "받음", working: "진행 중", completed: "끝", failed: "실패", canceled: "취소" };

/**
 * External agents using DevHub as their hands (runner/src/agents.ts): a key per agent, the addresses to
 * give it (A2A card, OpenAPI, MCP), and what each agent asked lately.
 */
export function AgentsPanel({ runner }: { runner: RunnerApi }) {
  const { settings, status, info, tunnel } = runner;
  const open = status === "open" && info?.demo !== true;
  const [agents, setAgents] = useState<AgentKey[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [tick, setTick] = useState(0);
  const [name, setName] = useState("");
  const [fresh, setFresh] = useState<{ name: string; key: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let stale = false;
    runnerFetch<{ agents: AgentKey[]; tasks: Task[] }>(settings, "/agents")
      .then((r) => {
        if (stale) return;
        setAgents(r.agents);
        setTasks(r.tasks);
      })
      .catch((e: Error) => !stale && setError(e.message));
    return () => {
      stale = true;
    };
  }, [open, settings, tick]);

  if (!open) return <p className="text-sm text-muted">러너에 연결하면 볼 수 있습니다.</p>;

  // outside agents reach the PC through the tunnel
  const base = tunnel?.state === "running" && tunnel.url ? tunnel.url : null;

  async function create() {
    setError(null);
    try {
      const r = await runnerFetch<{ key: string; agent: AgentKey }>(settings, "/agents", { method: "POST", body: JSON.stringify({ name }) });
      setFresh({ name: r.agent.name, key: r.key });
      setName("");
      setTick((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function revoke(id: string) {
    setError(null);
    try {
      await runnerFetch(settings, `/agents/${id}/revoke`, { method: "POST", body: "{}" });
      setTick((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const row = (label: string, value: string) => (
    <div className="flex items-center gap-2">
      <span className="w-20 shrink-0 text-muted">{label}</span>
      <code className="min-w-0 flex-1 truncate rounded bg-accent/10 px-1 py-0.5 text-[11px]">{value}</code>
      <button className="btn min-h-7 text-[11px]" onClick={() => void navigator.clipboard.writeText(value)}>
        복사
      </button>
    </div>
  );

  return (
    <div className="space-y-3 text-sm">
      <p className="text-xs text-muted">개인 AI 에이전트(Pickle 같은 것)·다른 회사의 AI·자동화가 DevHub에 개발 일을 맡기고 결과를 받게 합니다. 에이전트마다 키를 따로 주고, 언제든 하나씩 막을 수 있습니다. 파괴적인 일은 사람 확인 없이 하지 않습니다.</p>
      <div className="space-y-1 rounded border border-border p-2 text-xs">
        <div className="font-medium">에이전트에게 줄 주소</div>
        {base ? (
          <>
            {row("A2A 카드", `${base}/.well-known/agent-card.json`)}
            {row("REST", `${base}/runner/agent/ask`)}
            {row("OpenAPI", `${base}/runner/agent/openapi.json`)}
          </>
        ) : (
          <p className="text-warn">밖의 에이전트는 원격 접속(터널)으로 들어옵니다. 설정 → 폰이나 밖에서 들어오기에서 터널을 여세요.</p>
        )}
        <p className="text-muted">인증: Authorization: Bearer &lt;키&gt;. MCP를 쓰는 에이전트는 원격 접속의 MCP 주소를 쓰세요. 결과 콜백 서명: X-DevHub-Signature = HMAC-SHA256(sha256(키), &quot;t.본문&quot;).</p>
      </div>
      <div className="flex gap-2">
        <input className="input min-h-10 flex-1" placeholder="에이전트 이름 (예: Pickle)" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
        <button className="btn btn-primary min-h-10 text-xs" disabled={!name.trim()} onClick={() => void create()}>
          키 만들기
        </button>
      </div>
      {fresh && (
        <div className="space-y-1 rounded border border-warn/60 p-2 text-xs">
          <p>
            <b>{fresh.name}</b> 키입니다. 지금 한 번만 보입니다. 에이전트 설정에 붙여 넣으세요.
          </p>
          {row("키", fresh.key)}
          <button className="btn min-h-8 text-xs" onClick={() => setFresh(null)}>
            저장했어요
          </button>
        </div>
      )}
      {agents.length > 0 && (
        <ul className="space-y-1">
          {agents.map((a) => (
            <li key={a.id} className="flex items-center gap-2 rounded border border-border px-2 py-1.5 text-xs">
              <span className="font-medium">{a.name}</span>
              <span className="text-muted">
                {a.uses}회 · {a.lastUsedAt ? `마지막 ${fmtTime(a.lastUsedAt)}` : "아직 안 씀"}
              </span>
              <button className="btn ml-auto min-h-8 text-xs" onClick={() => void revoke(a.id)}>
                막기
              </button>
            </li>
          ))}
        </ul>
      )}
      {tasks.length > 0 && (
        <div className="space-y-1">
          <div className="text-xs font-medium">에이전트가 맡긴 일</div>
          <ul className="space-y-1">
            {tasks.map((t) => (
              <li key={t.id} className="rounded border border-border px-2 py-1.5 text-xs">
                <div className="flex gap-2">
                  <span className="text-muted">{t.agent}</span>
                  <span className="truncate">{t.request.split("\n")[0]}</span>
                  <span className="ml-auto shrink-0 text-muted">
                    {STATE[t.state] ?? t.state} · {fmtTime(t.createdAt)}
                  </span>
                </div>
                {t.reply && <div className="mt-0.5 line-clamp-2 text-muted">{t.reply}</div>}
                {t.sessions.length > 0 && <div className="text-[11px] text-muted">세션 {t.sessions.filter((s) => s.done).length}/{t.sessions.length} 끝{t.callbackResult ? ` · 콜백 ${t.callbackResult}` : ""}</div>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {error && <p className="text-xs text-danger">{error}</p>}
    </div>
  );
}
