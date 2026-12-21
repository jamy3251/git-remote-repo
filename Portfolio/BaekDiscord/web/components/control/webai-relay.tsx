"use client";

import { useEffect, useState } from "react";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { RepoPicker, useRepos } from "./repo-picker";
import { chatFrom, useWebChats } from "./web-chats";

interface Check {
  path: string;
  kind: "new" | "change" | "same" | "diff";
  ok: boolean;
  note: string;
  added?: number;
  removed?: number;
}
interface Read {
  files: string[];
  diffs: number;
  wants: string[];
  asks: Array<{ title: string; why: string; how: string }>;
  handoff: { title: string } | null;
  checks: Check[];
  retry: string | null;
}
interface Applied {
  written: string[];
  skipped: Check[];
  snapshot: string | null;
  handoffFile: string | null;
  asks: string[];
  report: string | null;
  wants: string[];
  retry: string | null;
}
interface Conv {
  agent: "claude" | "codex";
  id: string;
  title: string;
  firstPrompt: string;
  updatedAt: number;
  oneOff?: boolean;
}

const KIND: Record<Check["kind"], string> = { new: "새 파일", change: "고침", same: "그대로", diff: "diff" };

/**
 * 붙여 넣기 왕복 (runner/src/webrelay.ts): any web AI without a connector. A bundle to paste into the chat, and the
 * answer pasted back is read into files, a handoff record, asks and a change report. Nothing changes before "적용".
 */
export function WebAiRelay({ runner, onReports }: { runner: RunnerApi; onReports?: () => void }) {
  const { settings } = runner;
  const { folders } = useRepos(runner);
  const [repo, setRepo] = useState("");
  const cwd = repo || folders[0] || "";
  const [task, setTask] = useState("");
  const [files, setFiles] = useState("");
  const [convs, setConvs] = useState<Conv[]>([]);
  const webChats = useWebChats(runner, cwd || null).chats;
  const [conv, setConv] = useState("");
  const [round, setRound] = useState(1);
  const [packet, setPacket] = useState<{ packet: string; chars: number; files: string[]; missing: string[]; left?: string[]; trimmed?: string[] } | null>(null);
  const [answer, setAnswer] = useState("");
  const [read, setRead] = useState<Read | null>(null);
  const [applied, setApplied] = useState<Applied | null>(null);
  const [who, setWho] = useState("claude.ai");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!cwd) return;
    let stale = false;
    runnerFetch<{ conversations: Conv[] }>(settings, `/conversations?cwd=${encodeURIComponent(cwd)}&limit=15&oneOff=1`)
      .then((r) => !stale && setConvs(r.conversations))
      .catch(() => !stale && setConvs([]));
    return () => {
      stale = true;
    };
  }, [settings, cwd]);

  async function run<T>(name: string, route: string, body: unknown): Promise<T | null> {
    setBusy(name);
    setErr(null);
    try {
      return await runnerFetch<T>(settings, route, { method: "POST", body: JSON.stringify(body) });
    } catch (e) {
      setErr((e as Error).message);
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function make(nextRound = round, wanted = files) {
    const [agent, id] = conv ? conv.split(":") : [undefined, undefined];
    const r = await run<NonNullable<typeof packet>>("packet", "/webai/packet", { cwd, task, files: wanted.split(/\s*\n\s*/).filter(Boolean), ...(agent === "web" ? { webchat: id } : { agent, id }), round: nextRound });
    if (!r) return;
    setPacket(r);
    setCopied(false);
    try {
      await navigator.clipboard.writeText(r.packet);
      setCopied(true);
    } catch {
      /* copy by hand from the box */
    }
  }

  async function check() {
    const r = await run<Read>("read", "/webai/read", { cwd, text: answer });
    if (r) {
      setRead(r);
      setApplied(null);
      setRetryCopied(false);
    }
  }

  async function apply() {
    const r = await run<Applied>("apply", "/webai/apply", { cwd, text: answer, who });
    if (r) {
      setApplied(r);
      setRead(null);
    }
  }

  async function more() {
    const wanted = [...new Set([...(applied?.wants ?? read?.wants ?? []), ...files.split(/\s*\n\s*/).filter(Boolean)])].join("\n");
    setFiles(wanted);
    setRound(round + 1);
    setAnswer("");
    setRead(null);
    setApplied(null);
    await make(round + 1, wanted);
  }

  const wants = applied?.wants ?? read?.wants ?? [];
  const retry = applied?.retry ?? read?.retry ?? null;
  const [retryCopied, setRetryCopied] = useState(false);

  return (
    <div className="space-y-3 text-sm">
      <p className="text-xs leading-5 text-muted">
        커넥터 없이 claude.ai·ChatGPT·Gemini 어느 웹 채팅이든 같이 일합니다. 묶음을 복사해 채팅에 붙여 넣고, AI의 답 전체를 채팅의 복사 버튼으로 복사해 아래에 붙여 넣으면 고친 파일·인계 기록·부탁을 읽어 들입니다. 적용 전에는 아무것도 바뀌지 않고, 고친 것은 변경 보고서로 남아 사람이 보고 커밋합니다.
      </p>

      <section className="space-y-2">
        <div className="text-xs font-medium">1. 묶음 만들기</div>
        <RepoPicker id="webai-repo" value={cwd} onChange={setRepo} folders={folders} />
        <textarea className="input min-h-20 text-sm" aria-label="웹 AI에게 시킬 일" value={task} maxLength={8000} placeholder="웹 AI에게 시킬 일 (예: calc.js에 div 넣고 0으로 나누면 오류를 던지게)" onChange={(e) => setTask(e.target.value)} />
        <label className="block">
          <span className="label">이어서 할 대화 (선택)</span>
          <select className="input min-h-10 text-sm" value={conv} onChange={(e) => setConv(e.target.value)}>
            <option value="">없음: 인계 기록만 넣기</option>
            {webChats?.map((c) => (
              <option key={c.id} value={`web:${c.id}`}>
                {chatFrom(c)} · {c.title.slice(0, 60)}
              </option>
            ))}
            {convs.map((c) => (
              <option key={`${c.agent}:${c.id}`} value={`${c.agent}:${c.id}`}>
                {c.agent === "claude" ? "Claude Code" : "Codex"}{c.oneOff ? " (한 번 실행)" : ""} · {(c.title || c.firstPrompt).slice(0, 60)}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="label">함께 보낼 파일 (한 줄에 하나, 지금 바뀐 파일은 저절로 들어감)</span>
          <textarea className="input min-h-14 font-mono text-xs" value={files} placeholder="src/calc.js" onChange={(e) => setFiles(e.target.value)} />
        </label>
        <button className="btn btn-primary min-h-10" disabled={!cwd || !task.trim() || busy !== null} onClick={() => void make()}>
          {busy === "packet" ? "만드는 중" : round > 1 ? `${round}번째 묶음 만들고 복사` : "묶음 만들고 복사"}
        </button>
        {packet && (
          <div className="space-y-1.5 rounded border border-border p-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className={copied ? "text-ok" : "text-muted"}>{copied ? "복사했습니다. 웹 채팅에 붙여 넣으세요." : "아래 글을 복사해 붙여 넣으세요."}</span>
              <span className="text-muted">
                {packet.chars.toLocaleString()}자 · 파일 {packet.files.length}개
              </span>
              {packet.missing.length > 0 && <span className="text-warn">못 넣은 파일: {packet.missing.join(", ")}</span>}
              {!!packet.left?.length && <span className="text-warn">길이 한도로 다음 묶음에: {packet.left.join(", ")} (웹 AI가 [파일 요청]으로 달라고 합니다)</span>}
              {!!packet.trimmed?.length && <span className="text-muted">줄여서 넣음: {packet.trimmed.join(", ")}</span>}
            </div>
            <textarea readOnly className="input min-h-24 font-mono text-[11px]" value={packet.packet} onFocus={(e) => e.currentTarget.select()} />
          </div>
        )}
      </section>

      <section className="space-y-2">
        <div className="text-xs font-medium">2. 웹 AI의 답 붙여 넣기</div>
        <textarea
          className="input min-h-28 font-mono text-xs"
          aria-label="웹 AI의 답"
          value={answer}
          placeholder="웹 채팅의 복사 버튼으로 답 전체를 복사해 붙여 넣으세요"
          onChange={(e) => {
            setAnswer(e.target.value);
            setRead(null);
            setApplied(null);
          }}
        />
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn min-h-10" disabled={!cwd || !answer.trim() || busy !== null} onClick={() => void check()}>
            {busy === "read" ? "읽는 중" : "읽어 보기"}
          </button>
          <input className="input min-h-10 w-40 text-sm" aria-label="어느 AI의 답인지" value={who} maxLength={40} onChange={(e) => setWho(e.target.value)} />
          <span className="text-xs text-muted">인계 기록과 보고서에 이 이름으로 남습니다</span>
        </div>
      </section>

      {err && <p className="text-xs text-danger">{err}</p>}

      {read && (
        <section className="space-y-2 rounded border border-border p-2.5">
          {read.checks.length === 0 && <p className="text-xs text-muted">바꿀 파일이 없는 답입니다.</p>}
          <ul className="space-y-1">
            {read.checks.map((c, i) => (
              <li key={i} className="flex flex-wrap items-baseline gap-2 text-xs">
                <span className={`w-12 shrink-0 ${c.ok ? "text-ok" : "text-danger"}`}>{c.ok ? KIND[c.kind] : "안 됨"}</span>
                <span className="font-mono">{c.path}</span>
                {c.added !== undefined && (
                  <span className="text-muted">
                    +{c.added} −{c.removed ?? 0}
                  </span>
                )}
                {!c.ok && <span className="text-danger">{c.note}</span>}
              </li>
            ))}
          </ul>
          {read.handoff && <p className="text-xs">인계 기록: {read.handoff.title}</p>}
          {!read.handoff && <p className="text-xs text-warn">인계 기록이 없습니다. 다음 AI가 판단을 모릅니다(그래도 적용은 됩니다).</p>}
          {read.asks.map((a) => (
            <p key={a.title} className="text-xs text-warn">
              부탁: {a.title}
            </p>
          ))}
          <button className="btn btn-primary min-h-10" disabled={busy !== null} onClick={() => void apply()}>
            {busy === "apply" ? "적용하는 중" : read.checks.some((c) => c.ok && c.kind !== "same") ? "적용" : "기록과 부탁만 남기기"}
          </button>
        </section>
      )}

      {applied && (
        <section className="space-y-1 rounded border border-border p-2.5 text-xs">
          <p className="text-ok">
            {applied.written.length ? `파일 ${applied.written.length}개를 바꿨습니다: ${applied.written.join(", ")}` : "바꾼 파일은 없습니다."}
          </p>
          {applied.skipped.map((c, i) => (
            <p key={i} className="text-danger">
              건너뜀 {c.path}: {c.note}
            </p>
          ))}
          {applied.snapshot && <p className="text-muted">적용 전 상태를 임시 저장했습니다({applied.snapshot}). 총괄 통제의 임시 저장에서 되돌릴 수 있습니다.</p>}
          {applied.handoffFile && <p>인계 기록: {applied.handoffFile}</p>}
          {applied.asks.length > 0 && <p className="text-warn">부탁 {applied.asks.length}개를 부탁함에 올렸습니다.</p>}
          {applied.report && (
            <p>
              변경 보고서 {applied.report}
              {onReports && (
                <button className="ml-2 text-accent underline" onClick={onReports}>
                  열기
                </button>
              )}
            </p>
          )}
        </section>
      )}

      {retry && (
        <section className="flex flex-wrap items-center gap-2 rounded border border-warn/50 p-2.5 text-xs">
          <span className="min-w-0 flex-1">넣지 못한 파일이 있습니다. 그 파일의 지금 내용을 붙여 전체를 다시 달라는 글을 만들었습니다.</span>
          <button
            className="btn min-h-9 text-xs"
            onClick={() =>
              void navigator.clipboard
                .writeText(retry)
                .then(() => setRetryCopied(true))
                .catch(() => undefined)
            }
          >
            {retryCopied ? "복사됨: 채팅에 붙여 넣으세요" : "다시 요청할 글 복사"}
          </button>
        </section>
      )}

      {wants.length > 0 && (
        <section className="flex flex-wrap items-center gap-2 rounded border border-border p-2.5 text-xs">
          <span>웹 AI가 더 보고 싶어 하는 파일: {wants.join(", ")}</span>
          <button className="btn min-h-9 text-xs" disabled={busy !== null} onClick={() => void more()}>
            그 파일 넣어 다음 묶음 만들기
          </button>
        </section>
      )}
    </div>
  );
}
