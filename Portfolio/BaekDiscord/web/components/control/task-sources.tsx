"use client";

import { useState } from "react";
import type { IssueItem, TaskTemplate } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";

export interface PickedTask {
  prompt: string;
  goal?: string;
  preset?: string;
  name?: string;
}

type Panel = { kind: "templates"; root: string | null; items: TaskTemplate[] } | { kind: "issues"; items: Array<IssueItem & { prompt: string }> } | { kind: "save" } | null;

/**
 * Where an instruction can come from besides typing it: the project's shared templates
 * (`.devhub/templates`, committed with the code) or an open GitHub issue. Also saves the current
 * instruction as a template for the team.
 */
export function TaskSources({ runner, cwd, prompt, goal, preset, onPick }: { runner: RunnerApi; cwd: string; prompt: string; goal: string; preset: string; onPick: (t: PickedTask) => void }) {
  const { settings, status, info } = runner;
  const [panel, setPanel] = useState<Panel>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [saved, setSaved] = useState<string | null>(null);
  if (status !== "open" || info?.demo === true) return null;
  const folder = cwd.trim();
  const q = folder ? `?cwd=${encodeURIComponent(folder)}` : "";

  async function load(kind: "templates" | "issues") {
    if (panel?.kind === kind) return setPanel(null);
    setBusy(true);
    setErr(null);
    setSaved(null);
    try {
      if (kind === "templates") {
        const r = await runnerFetch<{ root: string | null; templates: TaskTemplate[] }>(settings, `/templates${q}`);
        setPanel({ kind, root: r.root, items: r.templates });
      } else {
        const r = await runnerFetch<{ issues: Array<IssueItem & { prompt: string }> }>(settings, `/issues${q}`);
        setPanel({ kind, items: r.issues });
      }
    } catch (e) {
      setErr((e as Error).message);
      setPanel(null);
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setBusy(true);
    setErr(null);
    try {
      const r = await runnerFetch<{ root: string; template: TaskTemplate }>(settings, "/templates", { method: "POST", body: JSON.stringify({ cwd: folder || undefined, title, prompt, goal: goal || undefined, preset }) });
      setSaved(`저장했습니다: .devhub/templates/${r.template.id}.md (${r.root}). 커밋하면 팀원도 씁니다.`);
      setPanel(null);
      setTitle("");
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const pick = (t: PickedTask) => {
    onPick(t);
    setPanel(null);
  };

  return (
    <div className="text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted">가져오기</span>
        <button type="button" className={`btn min-h-9 px-3 text-xs ${panel?.kind === "templates" ? "border-accent" : ""}`} disabled={busy} onClick={() => void load("templates")}>
          팀 템플릿
        </button>
        <button type="button" className={`btn min-h-9 px-3 text-xs ${panel?.kind === "issues" ? "border-accent" : ""}`} disabled={busy} onClick={() => void load("issues")}>
          GitHub 이슈
        </button>
        <button type="button" className="btn min-h-9 px-3 text-xs" disabled={busy || !prompt.trim()} onClick={() => setPanel(panel?.kind === "save" ? null : { kind: "save" })} title="지금 지시를 이 프로젝트의 팀 템플릿으로 저장">
          템플릿으로 저장
        </button>
        {busy && <span className="text-muted">읽는 중…</span>}
      </div>
      {err && <p className="mt-1.5 text-danger">{err}</p>}
      {saved && <p className="mt-1.5 break-all text-muted">{saved}</p>}
      {panel?.kind === "templates" && (
        <div className="mt-2 rounded-md border border-border">
          {panel.items.length === 0 ? (
            <p className="px-3 py-2 text-muted">이 폴더의 프로젝트에는 템플릿이 없습니다. 지시를 쓰고 &ldquo;템플릿으로 저장&rdquo;을 누르면 .devhub/templates에 생깁니다.</p>
          ) : (
            <ul className="max-h-60 divide-y divide-border/70 overflow-y-auto">
              {panel.items.map((t) => (
                <li key={t.id}>
                  <button type="button" className="block w-full px-3 py-2 text-left hover:bg-surface-2" onClick={() => pick({ prompt: t.prompt, goal: t.goal ?? undefined, preset: t.preset ?? undefined })}>
                    <span className="block text-sm text-foreground">{t.title}</span>
                    <span className="block truncate text-muted">{t.prompt.split(/\r?\n/)[0]}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {panel?.kind === "issues" && (
        <div className="mt-2 rounded-md border border-border">
          {panel.items.length === 0 ? (
            <p className="px-3 py-2 text-muted">열린 이슈가 없습니다.</p>
          ) : (
            <ul className="max-h-60 divide-y divide-border/70 overflow-y-auto">
              {panel.items.map((i) => (
                <li key={i.number}>
                  <button type="button" className="block w-full px-3 py-2 text-left hover:bg-surface-2" onClick={() => pick({ prompt: i.prompt, goal: `이슈 #${i.number} 해결: ${i.title}`.slice(0, 300), name: `#${i.number} ${i.title}`.slice(0, 60) })}>
                    <span className="block text-sm text-foreground">
                      <span className="text-muted">#{i.number}</span> {i.title}
                    </span>
                    {i.labels.length > 0 && <span className="block text-muted">{i.labels.join(", ")}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {panel?.kind === "save" && (
        <div className="mt-2 flex flex-wrap gap-2">
          <input className="input min-h-9 min-w-0 flex-1 text-xs" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="템플릿 이름 (예: 릴리스 전 점검)" aria-label="템플릿 이름" />
          <button type="button" className="btn btn-primary min-h-9 px-3 text-xs" disabled={busy || !title.trim()} onClick={() => void save()}>
            저장
          </button>
        </div>
      )}
    </div>
  );
}
