"use client";

import { useEffect, useState } from "react";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";

interface Diagnosis {
  cause: string;
  fix: string;
  action: { type: "send" | "interrupt-send" | "restart" | "none"; text?: string; note?: string };
  by: "ai" | "rule";
}
interface Issue {
  id: string;
  kind: string;
  sessionId: string;
  severity: "high" | "mid" | "low";
  title: string;
  evidence: string;
  diagnosis: Diagnosis | null;
  diagnosing: boolean;
  fixed: { action: string; by: "human" | "auto"; result: string } | null;
}
interface Overview {
  running: number;
  working: number;
  waiting: number;
  idle: number;
  finishedRecently: number;
  failedRecently: number;
  issues: Issue[];
  scannedAt: number;
  auto: boolean;
}

const SEV = { high: { text: "심각", cls: "border-danger/60 text-danger" }, mid: { text: "주의", cls: "border-warn/60 text-warn" }, low: { text: "참고", cls: "border-border text-muted" } };
const ACTION: Record<Diagnosis["action"]["type"], string> = { send: "세션에 지시 보내기", "interrupt-send": "멈추고 지시 보내기", restart: "이어받아 다시 시작", none: "" };

/**
 * The control AI's overall watch (runner/src/doctor.ts): every session at a glance, the problems found
 * across the parallel work, and for each the cause, the fix and one button to carry it out.
 */
export function DoctorBar({ runner, onOpenTerminal }: { runner: RunnerApi; onOpenTerminal?: (id: string) => void }) {
  const { settings, status, info } = runner;
  const open = status === "open" && info?.demo !== true;
  const [o, setO] = useState<Overview | null>(null);
  const [tick, setTick] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let stale = false;
    runnerFetch<Overview>(settings, "/doctor")
      .then((r) => !stale && setO(r))
      .catch(() => {});
    const t = setTimeout(() => setTick((n) => n + 1), 15_000);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [open, settings, tick, runner.sessions.length]);

  if (!open || !o) return null;

  async function act(path: string, key: string) {
    setBusy(key);
    setError(null);
    try {
      const r = await runnerFetch<{ overview?: Overview } & Partial<Overview>>(settings, path, { method: "POST", body: "{}" });
      setO(r.overview ?? (r as Overview));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const open_ = o.issues.filter((i) => !i.fixed);
  return (
    <section className={`card p-3 text-sm ${open_.some((i) => i.severity === "high") ? "border-danger/50" : ""}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="font-medium">관제 총괄</h2>
        <span className="text-xs text-muted">
          실행 {o.running} · 일하는 중 {o.working} · 기다림 {o.waiting} · 최근 끝남 {o.finishedRecently}
          {o.failedRecently ? ` (실패 ${o.failedRecently})` : ""}
        </span>
        <span className={`text-xs ${open_.length ? "text-warn" : "text-ok"}`}>{open_.length ? `문제 ${open_.length}` : "문제 없음"}</span>
        <button className="btn ml-auto min-h-8 text-xs" disabled={busy !== null} onClick={() => void act("/doctor/scan", "scan")}>
          {busy === "scan" ? "점검 중…" : "지금 점검"}
        </button>
      </div>
      {o.issues.length > 0 && (
        <ul className="mt-2 space-y-2">
          {o.issues.map((i) => (
            <li key={i.id} className={`rounded border p-2 ${i.fixed ? "border-border opacity-70" : SEV[i.severity].cls.split(" ")[0]}`}>
              <div className="flex items-start gap-2">
                <span className={`shrink-0 rounded border px-1 text-[11px] ${SEV[i.severity].cls}`}>{SEV[i.severity].text}</span>
                <span className="break-words text-xs">{i.title}</span>
              </div>
              {i.fixed ? (
                <p className="mt-1 text-xs text-ok">
                  조치함({i.fixed.by === "auto" ? "자동" : "승인"}): {i.fixed.result}
                </p>
              ) : (
                <>
                  {i.diagnosis && (
                    <div className="mt-1 space-y-0.5 text-xs">
                      <p>
                        <span className="text-muted">원인</span> {i.diagnosis.cause}
                      </p>
                      <p>
                        <span className="text-muted">해결</span> {i.diagnosis.fix}
                      </p>
                      {i.diagnosis.action.text && <p className="whitespace-pre-wrap rounded bg-accent/10 px-2 py-1 text-[11px]">보낼 지시: {i.diagnosis.action.text}</p>}
                      <p className="text-[11px] text-muted">{i.diagnosis.by === "ai" ? "판단 엔진 진단" : "규칙 진단"}</p>
                    </div>
                  )}
                  <div className="mt-1 flex flex-wrap gap-1">
                    {!i.diagnosis && (
                      <button className="btn min-h-8 text-xs" disabled={busy !== null || i.diagnosing} onClick={() => void act(`/doctor/issues/${encodeURIComponent(i.id)}/diagnose`, i.id)}>
                        {busy === i.id || i.diagnosing ? "진단 중…" : "원인 진단"}
                      </button>
                    )}
                    {i.diagnosis && i.diagnosis.action.type !== "none" && (
                      <button className="btn btn-primary min-h-8 text-xs" disabled={busy !== null} onClick={() => void act(`/doctor/issues/${encodeURIComponent(i.id)}/fix`, i.id)}>
                        {busy === i.id ? "조치 중…" : ACTION[i.diagnosis.action.type]}
                      </button>
                    )}
                    {onOpenTerminal && i.kind !== "overlap" && (
                      <button className="btn min-h-8 text-xs" onClick={() => onOpenTerminal(i.sessionId)}>
                        터미널
                      </button>
                    )}
                    <button className="btn min-h-8 text-xs" onClick={() => setShown(shown === i.id ? null : i.id)}>
                      {shown === i.id ? "증거 접기" : "증거"}
                    </button>
                  </div>
                  {shown === i.id && <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap rounded border border-border p-2 text-[11px]">{i.evidence || "(없음)"}</pre>}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {error && <p className="mt-2 text-xs text-danger">{error}</p>}
    </section>
  );
}
