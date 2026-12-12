"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useRunner, type RunnerApi } from "@/lib/runner/use-runner";
import { TerminalScreen } from "@/components/control/terminal-screen";
import { buildScene, describe, type OfficeAgent, type OfficeDoc, type OfficeScene, type Tone } from "./behavior";
import { lookOf } from "./characters";
import { useOfficeData } from "./use-office-data";
import type { WorldApi } from "./world";

const TONE_TEXT: Record<Tone, string> = {
  accent: "text-accent",
  warn: "text-warn",
  danger: "text-danger",
  ok: "text-ok",
  muted: "text-muted",
};
const TONE_BORDER: Record<Tone, string> = {
  accent: "border-accent/60 text-accent",
  warn: "border-warn/60 text-warn",
  danger: "border-danger/60 text-danger",
  ok: "border-ok/60 text-ok",
  muted: "border-border text-muted",
};

let webglCache: boolean | null = null;
/** Checked once per page load: every check opens a WebGL context, and browsers cap how many stay alive. */
function webglAvailable(): boolean {
  if (webglCache !== null) return webglCache;
  try {
    const c = document.createElement("canvas");
    const gl = c.getContext("webgl2") || c.getContext("webgl");
    webglCache = !!gl;
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    webglCache = false;
  }
  return webglCache;
}
const noop = () => () => {};

/** The 3D office: every AI the runner runs is a character that works, thinks, waits and talks. */
export function OfficeView() {
  const runner = useRunner();
  const { input, demo, reason } = useOfficeData(runner);
  const scene = useMemo(() => buildScene(input), [input]);
  const webgl = useSyncExternalStore(noop, webglAvailable, () => true);
  const [mode, setMode] = useState<"3d" | "list">("3d");
  const [selected, setSelected] = useState<string | null>(null);
  const [termId, setTermId] = useState<string | null>(null);
  const worldRef = useRef<WorldApi | null>(null);
  const show3d = webgl && mode === "3d";
  const agent = selected ? scene.agents.find((a) => a.id === selected) ?? null : null;
  const termSession = termId ? runner.sessions.find((s) => s.id === termId) : undefined;

  const counts = useMemo(() => {
    const n = { work: 0, wait: 0, err: 0 };
    for (const a of scene.agents) {
      if (a.activity === "typing" || a.activity === "thinking" || a.activity === "debating") n.work++;
      if (a.activity === "waiting") n.wait++;
      if (a.activity === "error") n.err++;
    }
    return n;
  }, [scene]);

  const pick = (id: string | null) => {
    setSelected(id);
    worldRef.current?.select(id);
  };

  return (
    <div className="space-y-3">
      <style>{OVERLAY_CSS}</style>
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="font-medium">AI 사무실</h1>
        {demo ? <span className="badge border-warn/60 text-warn">데모</span> : null}
        <span className="text-xs text-muted">
          AI {scene.agents.length} · 작업 {counts.work}
          {counts.wait ? <span className="text-warn"> · 기다림 {counts.wait}</span> : null}
          {counts.err ? <span className="text-danger"> · 오류 {counts.err}</span> : null}
        </span>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5 [&_.btn]:whitespace-nowrap">
          {webgl ? (
            <button type="button" className="btn min-h-9" onClick={() => setMode(mode === "3d" ? "list" : "3d")}>
              {mode === "3d" ? "목록으로 보기" : "3D로 보기"}
            </button>
          ) : null}
          {show3d ? (
            <>
              <button type="button" className="btn min-h-9" onClick={() => worldRef.current?.zoomBy(1.2)}>
                확대
              </button>
              <button type="button" className="btn min-h-9" onClick={() => worldRef.current?.zoomBy(1 / 1.2)}>
                축소
              </button>
              <button
                type="button"
                className="btn min-h-9"
                onClick={() => {
                  pick(null);
                  worldRef.current?.resetView();
                }}
              >
                전체 보기
              </button>
            </>
          ) : null}
          <Link href="/control" className="btn min-h-9">
            관제로
          </Link>
        </div>
      </div>
      {reason ? (
        <p className="text-xs text-muted" role="note">
          {reason}
        </p>
      ) : null}
      {!webgl ? <p className="text-xs text-muted">이 브라우저는 3D(WebGL)를 쓸 수 없어 목록으로 보여 줍니다.</p> : null}

      <div className="relative">
        {show3d ? (
          <WorldHost scene={scene} worldRef={worldRef} onSelect={setSelected} />
        ) : (
          <OfficeList scene={scene} selected={selected} onSelect={pick} />
        )}
        {agent ? <AgentPanel agent={agent} runner={runner} demo={demo} onClose={() => pick(null)} onTerminal={setTermId} /> : null}
      </div>
      {termSession ? <TerminalScreen session={termSession} runner={runner} onClose={() => setTermId(null)} /> : null}
    </div>
  );
}

function WorldHost({ scene, worldRef, onSelect }: { scene: OfficeScene; worldRef: React.RefObject<WorldApi | null>; onSelect: (id: string | null) => void }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef(scene);
  const selectRef = useRef(onSelect);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");

  useEffect(() => {
    sceneRef.current = scene;
    worldRef.current?.update(scene);
  }, [scene, worldRef]);
  useEffect(() => {
    selectRef.current = onSelect;
  }, [onSelect]);

  useEffect(() => {
    const host = hostRef.current;
    const overlay = overlayRef.current;
    if (!host || !overlay) return;
    let api: WorldApi | null = null;
    let gone = false;
    // three.js is only downloaded here, never by the rest of /control.
    import("./world")
      .then((m) => m.startWorld(host, overlay, { onSelect: (id) => selectRef.current(id) }))
      .then((w) => {
        if (gone) {
          w.dispose();
          return;
        }
        api = w;
        worldRef.current = w;
        w.update(sceneRef.current);
        setState("ready");
      })
      .catch((e) => {
        console.error("사무실 3D를 열지 못했습니다", e);
        if (!gone) setState("failed");
      });
    return () => {
      gone = true;
      api?.dispose();
      if (worldRef.current === api) worldRef.current = null;
    };
  }, [worldRef]);

  return (
    <div className="card relative h-[calc(100dvh-10.5rem)] min-h-[420px] overflow-hidden">
      <div ref={hostRef} className="absolute inset-0" />
      <div ref={overlayRef} className="pointer-events-none absolute inset-0 overflow-hidden" />
      {state !== "ready" ? (
        <div className="absolute inset-0 grid place-items-center text-sm text-muted">{state === "loading" ? "사무실을 여는 중…" : "3D 화면을 열지 못했습니다. 목록으로 보기를 누르세요."}</div>
      ) : null}
      <p className="pointer-events-none absolute bottom-2 left-3 text-[11px] text-muted">AI를 누르면 자세히 보입니다. 끌어서 이동, 휠·두 손가락으로 확대.</p>
    </div>
  );
}

function OfficeList({ scene, selected, onSelect }: { scene: OfficeScene; selected: string | null; onSelect: (id: string) => void }) {
  return (
    <div className="grid gap-3 lg:grid-cols-[1fr_320px]">
      <section className="card">
        <div className="border-b border-border px-3 py-2.5">
          <h2 className="text-sm font-medium">일하는 AI</h2>
          <p className="text-xs text-muted">3D 화면과 같은 내용입니다. 누르면 자세히 보입니다.</p>
        </div>
        <ul className="divide-y divide-border">
          {scene.agents.map((a) => (
            <li key={a.id}>
              <button type="button" onClick={() => onSelect(a.id)} className={`flex min-h-10 w-full items-start gap-2 px-3 py-2 text-left ${selected === a.id ? "bg-surface-2" : ""}`}>
                <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ background: lookOf(a.kind).tint }} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 text-sm">
                    <span className="truncate font-medium">{a.name}</span>
                    <span className={`badge ${TONE_BORDER[a.tone]}`}>{a.marker ?? a.stateLabel}</span>
                  </span>
                  <span className="block truncate text-xs text-muted">
                    {lookOf(a.kind).label} · {describe(a)}
                  </span>
                  {a.bubble ? <span className="mt-1 block rounded-md bg-surface-2 px-2 py-1 text-[13px] line-clamp-2">{a.bubble.text}</span> : null}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>
      <DocList docs={scene.docs} />
    </div>
  );
}

function DocList({ docs }: { docs: OfficeDoc[] }) {
  return (
    <section className="card">
      <div className="border-b border-border px-3 py-2.5">
        <h2 className="text-sm font-medium">문서 벽</h2>
        <p className="text-xs text-muted">끝난 일, 토론 결론, 변경 보고</p>
      </div>
      {docs.length ? (
        <ul className="divide-y divide-border">
          {docs.map((d) => (
            <li key={d.id} className="px-3 py-2">
              <div className="flex items-center gap-2 text-sm">
                <span className="truncate">{d.title}</span>
                {d.status ? <span className={`badge ml-auto shrink-0 ${TONE_BORDER[d.tone]}`}>{d.status}</span> : null}
              </div>
              <p className="text-xs text-muted line-clamp-2">{d.body}</p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-3 py-2.5 text-xs text-muted">아직 붙은 문서가 없습니다.</p>
      )}
    </section>
  );
}

const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*(\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

/** Last lines of a session's output, read from the live stream while the panel is open. */
function useOutputTail(runner: RunnerApi, sessionId: string | null, enabled: boolean): string[] {
  const [lines, setLines] = useState<string[]>([]);
  const { subscribe } = runner;
  useEffect(() => {
    if (!sessionId || !enabled) return;
    let buf = "";
    const off = subscribe(sessionId, (data) => {
      buf = (buf + data.replace(ANSI, "")).slice(-6000);
      const out = buf
        .split(/\r?\n|\r/)
        .map((l) => l.trimEnd())
        .filter((l) => l.trim());
      setLines(out.slice(-8));
    });
    return () => {
      off();
      setLines([]);
    };
  }, [subscribe, sessionId, enabled]);
  return lines;
}

function AgentPanel({ agent: a, runner, demo, onClose, onTerminal }: { agent: OfficeAgent; runner: RunnerApi; demo: boolean; onClose: () => void; onTerminal: (id: string) => void }) {
  const look = lookOf(a.kind);
  const live = !demo && runner.status === "open";
  const tail = useOutputTail(runner, a.sessionId, live);
  const lines = tail.length ? tail : a.lastLine ? [a.lastLine] : [];
  const canOpen = live && a.sessionId !== null && runner.sessions.some((s) => s.id === a.sessionId);
  return (
    <aside className="card absolute inset-x-2 bottom-2 z-10 max-h-[55%] overflow-y-auto shadow-lg lg:inset-x-auto lg:right-2 lg:top-2 lg:bottom-auto lg:max-h-[calc(100%-1rem)] lg:w-80" aria-label="AI 자세히">
      <div className="flex items-start gap-2 border-b border-border px-3 py-2.5">
        <span className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: look.tint }} />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-medium">{a.name}</h2>
          <p className="text-xs text-muted">{look.label}</p>
        </div>
        <button type="button" className="btn min-h-9" onClick={onClose}>
          닫기
        </button>
      </div>
      <dl className="space-y-1.5 px-3 py-2.5 text-xs">
        <Row k="상태">
          <span className={TONE_TEXT[a.tone]}>{a.stateLabel}</span>
        </Row>
        {a.task ? <Row k="하는 일">{a.task}</Row> : null}
        {a.folder ? (
          <Row k="폴더">
            <span className="block truncate font-mono text-[11px]">{a.folder}</span>
          </Row>
        ) : null}
        {a.sessionId ? (
          <Row k="세션">
            <span className="font-mono text-[11px]">{a.sessionId}</span>
          </Row>
        ) : null}
      </dl>
      {a.lastSaid ? (
        <div className="border-t border-border px-3 py-2.5">
          <p className="label">마지막 말</p>
          <p className="whitespace-pre-wrap rounded-md bg-surface-2 px-2 py-1.5 text-[13px]">{a.lastSaid.text}</p>
        </div>
      ) : null}
      {lines.length ? (
        <div className="border-t border-border px-3 py-2.5">
          <p className="label">마지막 출력</p>
          <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-md bg-background px-2 py-1.5 font-mono text-[11px] text-muted">{lines.join("\n")}</pre>
        </div>
      ) : null}
      {a.sessionId ? (
        <div className="border-t border-border px-3 py-2.5">
          {canOpen ? (
            <button type="button" className="btn btn-primary min-h-10 w-full justify-center" onClick={() => onTerminal(a.sessionId!)}>
              터미널 열기
            </button>
          ) : (
            <p className="text-[11px] text-muted">{demo ? "데모에서는 터미널을 열 수 없습니다." : "이 세션은 러너 목록에 없어 터미널을 열 수 없습니다."}</p>
          )}
        </div>
      ) : null}
    </aside>
  );
}

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-2">
      <dt className="w-14 shrink-0 text-muted">{k}</dt>
      <dd className="min-w-0 flex-1">{children}</dd>
    </div>
  );
}

/** Bubbles and markers are made by world.ts outside React; their look lives here. */
const OVERLAY_CSS = `
.office-float{position:absolute;left:0;top:0;display:flex;flex-direction:column;align-items:center;gap:4px;will-change:transform;visibility:hidden}
.office-marker{font-size:11px;line-height:16px;padding:1px 8px;border-radius:9999px;border:1px solid rgba(251,191,36,.7);color:#fbbf24;background:#12151a;font-weight:600}
.office-marker[data-tone=danger]{border-color:rgba(248,113,113,.75);color:#f87171}
.office-bubble{max-width:220px;font-size:12px;line-height:17px;padding:6px 9px;border-radius:8px;border:1px solid #262b34;background:rgba(24,28,35,.96);color:#e6e8eb;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden;word-break:keep-all;overflow-wrap:anywhere;position:relative}
.office-bubble::after{content:"";position:absolute;left:50%;bottom:-5px;width:8px;height:8px;margin-left:-4px;background:rgba(24,28,35,.96);border-right:1px solid #262b34;border-bottom:1px solid #262b34;transform:rotate(45deg)}
@media (max-width:640px){.office-bubble{max-width:160px;font-size:11px;line-height:15px;-webkit-line-clamp:3}}
`;
