"use client";

import { useCallback, useEffect, useState } from "react";
import type { OnboardingPack, TeamArea, TeamMember } from "@/lib/runner/protocol";
import type { RunnerApi } from "@/lib/runner/use-runner";
import { runnerFetch } from "@/lib/runner/settings";
import { RepoPicker, useRepos, when } from "./repo-picker";
import { TeamNow } from "./team-now";
import { AgentsNow } from "./agents-now";

const STATUS: Record<string, string> = { todo: "할 일", running: "진행 중", paste: "붙여넣기 대기", done: "끝", failed: "실패", skipped: "건너뜀", open: "검토 중", approved: "동의됨", rejected: "반대", committed: "커밋됨" };
const KIND: Record<OnboardingPack["firstTasks"][number]["kind"], string> = { review: "검토", task: "작업", read: "읽기" };
const day = (t: number | null) => (t ? new Date(t).toLocaleDateString("ko-KR", { month: "numeric", day: "numeric" }) : "-");

/** Render the guide's markdown lightly: headings and bullets, nothing else. */
function Guide({ text }: { text: string }) {
  return (
    <div className="space-y-1 text-[13px] leading-6">
      {text.split("\n").map((line, i) =>
        line.startsWith("## ") ? (
          <h4 key={i} className="pt-2 text-sm font-medium first:pt-0">
            {line.slice(3)}
          </h4>
        ) : line.startsWith("- ") ? (
          <p key={i} className="pl-3 -indent-3 text-muted">
            · {line.slice(2)}
          </p>
        ) : line.trim() ? (
          <p key={i} className="text-muted">
            {line}
          </p>
        ) : null,
      )}
    </div>
  );
}

/**
 * 팀과 합류 안내: who is on the project, and for a person who joins, what the control AI put together for
 * day one: where things stand, what was done so far, a map of who knows which folder, first tasks, rules,
 * a buddy and a checklist that fills in from the records. The map also names reviewers in the inbox.
 */
export function TeamView({ runner }: { runner: RunnerApi }) {
  const { settings, status, info } = runner;
  const { folders } = useRepos(runner);
  const [repo, setRepo] = useState("");
  const cwd = repo || folders[0] || "";
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [areas, setAreas] = useState<TeamArea[]>([]);
  const [form, setForm] = useState({ name: "", role: "", skills: "", aliases: "", focus: "", hours: "", buddy: "", reach: "" });
  const [openId, setOpenId] = useState<string | null>(null);
  const [pack, setPack] = useState<OnboardingPack | null>(null);
  const [writing, setWriting] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [reach, setReach] = useState<Record<string, string[]>>({});
  const [bot, setBot] = useState(false);
  const [contact, setContact] = useState({ telegram: "", discord: "" });
  const [note, setNote] = useState<string | null>(null);
  const [morning, setMorning] = useState<string | null>(null);
  const load = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    if (status !== "open" || info?.demo || !cwd) return;
    let stale = false;
    void runnerFetch<{ members: TeamMember[]; areas: TeamArea[]; reach?: Record<string, string[]>; telegramBot?: boolean }>(settings, `/team?cwd=${encodeURIComponent(cwd)}`)
      .then((r) => {
        if (stale) return;
        setMembers(r.members);
        setAreas(r.areas);
        setReach(r.reach ?? {});
        setBot(!!r.telegramBot);
        setErr(null);
      })
      .catch((e: Error) => !stale && setErr(e.message));
    return () => {
      stale = true;
    };
  }, [status, info?.demo, settings, cwd, tick]);

  // The open pack, polled while the AI writes the guide.
  useEffect(() => {
    if (!openId || !cwd || status !== "open") return;
    let stale = false;
    const read = () =>
      runnerFetch<{ pack: OnboardingPack; writing: boolean }>(settings, `/team/members/${encodeURIComponent(openId)}/onboarding?cwd=${encodeURIComponent(cwd)}`)
        .then((r) => {
          if (stale) return;
          setPack(r.pack);
          setWriting(r.writing);
        })
        .catch((e: Error) => !stale && setErr(e.message));
    void read();
    const t = setInterval(read, 4000);
    return () => {
      stale = true;
      clearInterval(t);
    };
  }, [openId, cwd, settings, status, tick]);

  async function post(key: string, path: string, body: unknown) {
    setBusy(key);
    setErr(null);
    try {
      const r = await runnerFetch<{ pack?: OnboardingPack }>(settings, path, { method: "POST", body: JSON.stringify({ root: cwd, ...(body as object) }) });
      if (r.pack) setPack(r.pack);
      load();
      return true;
    } catch (e) {
      setErr((e as Error).message);
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function add() {
    const ok = await post("add", "/team/members", {
      name: form.name,
      role: form.role,
      skills: form.skills,
      aliases: form.aliases,
      focus: form.focus,
      hoursPerWeek: Number(form.hours) || undefined,
      buddy: form.buddy || undefined,
      // Kept on this PC only; with it the guide also goes to the person.
      ...(form.reach.trim() ? (form.reach.trim().startsWith("https://") ? { discord: form.reach.trim() } : { telegram: form.reach.trim() }) : {}),
    });
    if (ok) {
      const id = form.name.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "");
      setForm({ name: "", role: "", skills: "", aliases: "", focus: "", hours: "", buddy: "", reach: "" });
      setOpenId(id || null);
      setWriting(true);
    }
  }

  async function saveContact(id: string) {
    setBusy("contact");
    setErr(null);
    setNote(null);
    try {
      const r = await runnerFetch<{ reach: string[]; warning?: string }>(settings, `/team/members/${encodeURIComponent(id)}/contact`, {
        method: "POST",
        body: JSON.stringify({ root: cwd, ...(contact.telegram.trim() ? { telegram: contact.telegram } : {}), ...(contact.discord.trim() ? { discord: contact.discord } : {}) }),
      });
      setContact({ telegram: "", discord: "" });
      setNote(r.warning ?? "저장했습니다. 이 PC에만 남습니다.");
      load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function clearContact(id: string) {
    if (await post("contact", `/team/members/${encodeURIComponent(id)}/contact`, { telegram: "", discord: "" })) setNote("연락처를 지웠습니다.");
  }

  async function sendNow(id: string) {
    setNote(null);
    if (await post("send", `/team/members/${encodeURIComponent(id)}/send`, {})) setNote("본인에게 보냈습니다.");
  }

  async function previewMorning(id: string) {
    setErr(null);
    try {
      const r = await runnerFetch<{ text: string | null }>(settings, `/team/members/${encodeURIComponent(id)}/briefing?cwd=${encodeURIComponent(cwd)}`);
      setMorning(r.text ?? "오늘은 이 사람에게 보낼 것이 없습니다. 아무것도 없으면 보내지 않습니다.");
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  function download() {
    if (!pack) return;
    const lines = [`# ${pack.member.name}님 합류 안내 · ${pack.project}`, "", pack.guide, "", "## 코드 지도", ...pack.areas.map((a) => `- ${a.module} (${a.field}) · ${a.people.join(", ") || "-"} · ${a.files.slice(0, 2).join(", ")}`)];
    const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `onboarding-${pack.member.id}.md`;
    a.click();
    URL.revokeObjectURL(url);
  }

  if (info?.demo) return <p className="card px-3 py-6 text-center text-sm text-muted">데모에서는 팀 기능을 쓸 수 없습니다.</p>;
  if (status !== "open") return <p className="card px-3 py-6 text-center text-sm text-muted">러너에 연결되면 표시됩니다</p>;

  const field = (k: keyof typeof form, label: string, ph: string, cls = "") => (
    <label className={`flex flex-col gap-1 text-xs text-muted ${cls}`}>
      {label}
      <input className="input min-h-9 text-sm text-foreground" value={form[k]} placeholder={ph} onChange={(e) => setForm((f) => ({ ...f, [k]: e.target.value }))} />
    </label>
  );

  return (
    <div className="space-y-3">
      <section className="card space-y-3 px-3 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <RepoPicker id="team-repo" value={cwd} onChange={setRepo} folders={folders} />
        </div>
        {!cwd && <p className="text-xs text-muted">프로젝트 폴더를 고르세요.</p>}
        <div className="grid gap-2 sm:grid-cols-3">
          {field("name", "이름", "예) 김민지")}
          {field("role", "역할", "예) 프론트엔드")}
          {field("skills", "할 줄 아는 것 (쉼표)", "react, css, 결제")}
          {field("aliases", "git 이름·별명 (쉼표)", "git user.name이 다르면")}
          {field("hours", "주당 시간", "예) 20")}
          {field("buddy", "버디 (비우면 AI가 고름)", members.map((m) => m.name).slice(0, 3).join(", ") || "팀원 이름")}
          {field("focus", "맡을 일", "예) 결제 화면 다듬기, 모바일 레이아웃", "sm:col-span-2")}
          {field("reach", "본인 연락처 (선택)", "텔레그램 채팅 번호 또는 디스코드 웹훅")}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn btn-primary min-h-10" disabled={!!busy || !form.name.trim() || !cwd} onClick={() => void add()}>
            {busy === "add" ? "추가하는 중…" : "팀원 추가하고 합류 안내 만들기"}
          </button>
          <span className="text-[11px] leading-5 text-muted">
            명단은 저장소의 .devhub/team.json에 남아 팀이 함께 봅니다. 추가하면 관제 AI가 안내를 써서 .devhub/onboarding/에 저장하고 팀에 알립니다. 본인 연락처를 넣으면 안내가 그 사람에게도 갑니다(연락처는 이 PC에만).
          </span>
        </div>
        {err && <p className="text-xs text-danger">{err}</p>}
      </section>

      <TeamNow runner={runner} cwd={cwd} />
      {cwd && <AgentsNow runner={runner} cwd={cwd} />}

      {members.length > 0 && (
        <section className="card">
          <header className="flex flex-wrap items-baseline gap-2 border-b border-border px-3 py-2.5">
            <h3 className="text-sm font-medium">
              팀 <span className="text-muted">{members.length}명</span>
            </h3>
            <span className="text-xs text-muted">사람을 누르면 합류 안내를 엽니다.</span>
          </header>
          <ul className="divide-y divide-border/70">
            {members.map((m) => (
              <li key={m.id}>
                <button className={`flex w-full flex-wrap items-baseline gap-2 px-3 py-2 text-left text-[13px] hover:bg-surface-2 ${openId === m.id ? "bg-surface-2" : ""}`} onClick={() => {
                    setOpenId(openId === m.id ? null : m.id);
                    setMorning(null);
                    setNote(null);
                  }}>
                  <span className="font-medium">{m.name}</span>
                  <span className="text-xs text-muted">{[m.role, m.skills.slice(0, 3).join(", "), m.hoursPerWeek ? `주 ${m.hoursPerWeek}시간` : ""].filter(Boolean).join(" · ")}</span>
                  {reach[m.id] && <span className="rounded border border-border px-1 text-[10px] text-muted">직접 연락</span>}
                  <span className="ml-auto text-[11px] text-muted">{when(m.joinedAt)} 합류</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {openId && pack && pack.member.id === openId && (
        <section className="card">
          <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5">
            <h3 className="text-sm font-medium">{pack.member.name}님 합류 안내</h3>
            <span className="text-xs text-muted">
              버디 {pack.buddy ?? "미정"} · {writing ? "관제 AI가 쓰는 중…" : pack.by === "ai" ? "관제 AI가 기록을 보고 씀" : "기록을 그대로 정리함"}
            </span>
            <div className="ml-auto flex gap-2">
              <button className="btn min-h-8 text-xs" disabled={writing || !!busy} onClick={() => void post("write", `/team/members/${encodeURIComponent(pack.member.id)}/write`, {}).then(() => setWriting(true))}>
                AI로 다시 쓰기
              </button>
              <button className="btn min-h-8 text-xs" onClick={download}>
                내려받기
              </button>
              <button
                className="btn min-h-8 text-xs text-danger"
                disabled={!!busy}
                onClick={() => void post("rm", `/team/members/${encodeURIComponent(pack.member.id)}/remove`, {}).then((ok) => ok && setOpenId(null))}
              >
                명단에서 빼기
              </button>
            </div>
          </header>

          <div className="grid gap-4 px-3 py-3 lg:grid-cols-[1.3fr_1fr]">
            <div>
              <Guide text={pack.guide} />
            </div>
            <div className="space-y-4">
              <div>
                <h4 className="text-xs font-medium">합류 체크리스트</h4>
                <ul className="mt-1.5 space-y-1">
                  {pack.checklist.map((c) => (
                    <li key={c.id} className="flex items-center gap-2 text-[13px]">
                      <input
                        type="checkbox"
                        checked={!!c.done}
                        disabled={!c.manual || !!busy}
                        onChange={(e) => void post(c.id, `/team/members/${encodeURIComponent(pack.member.id)}/step`, { step: c.id, done: e.target.checked })}
                        aria-label={c.label}
                      />
                      <span className={c.done ? "text-muted line-through" : ""}>{c.label}</span>
                      {!c.manual && <span className="text-[10px] text-muted">기록에서 자동</span>}
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <h4 className="text-xs font-medium">첫 할 일</h4>
                <ul className="mt-1.5 space-y-1.5">
                  {pack.firstTasks.length === 0 && <li className="text-xs text-muted">버디와 정하세요.</li>}
                  {pack.firstTasks.map((t, i) => (
                    <li key={i} className="text-[13px]">
                      <span className="mr-1.5 rounded border border-border px-1 text-[10px] text-muted">{KIND[t.kind]}</span>
                      {t.title}
                      <p className="text-xs text-muted">{t.why}</p>
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <h4 className="text-xs font-medium">지금 진행</h4>
                <ul className="mt-1.5 space-y-0.5 text-xs text-muted">
                  {pack.progress.goal && <li>작업판: {pack.progress.goal}</li>}
                  {pack.progress.tasks.slice(0, 6).map((t, i) => (
                    <li key={i}>
                      · {t.title} <span className="text-foreground">{STATUS[t.status] ?? t.status}</span>
                      {t.who ? ` · ${t.who}` : ""}
                    </li>
                  ))}
                  {pack.progress.errands.map((e, i) => (
                    <li key={`e${i}`}>
                      · 맡겨 둔 일 {e.goal.slice(0, 50)} ({e.done}/{e.total})
                    </li>
                  ))}
                  <li>
                    결재함 {pack.progress.inbox}건 · 도는 세션 {pack.progress.running.length}개 · 확인 대기 {pack.progress.waiting.length}개
                  </li>
                </ul>
              </div>
            </div>
          </div>

          <div className="space-y-2 border-t border-border px-3 py-3">
            <div className="flex flex-wrap items-baseline gap-2">
              <h4 className="text-xs font-medium">본인에게 보내기</h4>
              <span className="text-[11px] text-muted">
                {reach[pack.member.id] ? `연결됨 ${reach[pack.member.id].map((w) => (w === "telegram" ? "텔레그램" : "디스코드")).join(", ")}` : "연락처가 없으면 팀 채널에 한 줄만 갑니다"} · 연락처는 저장소가 아니라 이 PC에만 남습니다.
              </span>
            </div>
            <div className="grid gap-2 sm:grid-cols-[1fr_1.6fr_auto]">
              <label className="flex flex-col gap-1 text-xs text-muted">
                텔레그램 채팅 번호{bot ? "" : " (봇 토큰이 있어야 보냄)"}
                <input className="input min-h-9 text-sm text-foreground" value={contact.telegram} placeholder="봇에게 말을 건 뒤 받은 숫자" onChange={(e) => setContact((c) => ({ ...c, telegram: e.target.value }))} />
              </label>
              <label className="flex flex-col gap-1 text-xs text-muted">
                디스코드 웹훅 주소
                <input className="input min-h-9 text-sm text-foreground" value={contact.discord} placeholder="https://discord.com/api/webhooks/..." onChange={(e) => setContact((c) => ({ ...c, discord: e.target.value }))} />
              </label>
              <div className="flex items-end gap-2">
                <button className="btn min-h-9 text-xs" disabled={!!busy || (!contact.telegram.trim() && !contact.discord.trim())} onClick={() => void saveContact(pack.member.id)}>
                  {busy === "contact" ? "저장하는 중…" : "저장"}
                </button>
                <button className="btn btn-primary min-h-9 text-xs" disabled={!!busy || writing || !(reach[pack.member.id] ?? []).some((w) => w !== "telegram" || bot)} onClick={() => void sendNow(pack.member.id)}>
                  {busy === "send" ? "보내는 중…" : "지금 보내기"}
                </button>
                {reach[pack.member.id] && (
                  <button className="btn min-h-9 text-xs text-muted" disabled={!!busy} onClick={() => void clearContact(pack.member.id)}>
                    지우기
                  </button>
                )}
              </div>
            </div>
            {note && <p className="text-xs text-muted">{note}</p>}
            <div className="flex flex-wrap items-center gap-2">
              <button className="btn min-h-8 text-xs" onClick={() => (morning ? setMorning(null) : void previewMorning(pack.member.id))}>
                {morning ? "브리핑 닫기" : "아침 브리핑 미리 보기"}
              </button>
              <span className="text-[11px] text-muted">연락처가 있는 팀원은 아침 브리핑 시간(NOTIFY_BRIEFING_AT)에 이 프로젝트에서 자기 몫만 따로 받습니다.</span>
            </div>
            {morning && <pre className="whitespace-pre-wrap rounded border border-border bg-surface-2 px-3 py-2 font-sans text-xs leading-5 text-muted">{morning}</pre>}
          </div>

          <div className="border-t border-border px-3 py-3">
            <h4 className="text-xs font-medium">코드 지도</h4>
            <p className="mt-0.5 text-[11px] text-muted">커밋 기록에서 폴더마다 많이 다룬 사람을 뽑았습니다. 굵게 표시된 곳이 역할·맡을 일에 맞는 곳입니다. 같은 지도로 결재함이 검토자를 추천합니다.</p>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full min-w-[560px] text-xs">
                <thead>
                  <tr className="border-b border-border text-left text-muted">
                    <th className="py-1.5 pr-2 font-normal">폴더</th>
                    <th className="px-2 font-normal">분야</th>
                    <th className="px-2 font-normal">잘 아는 사람</th>
                    <th className="px-2 font-normal">최근</th>
                    <th className="px-2 font-normal">먼저 볼 파일</th>
                  </tr>
                </thead>
                <tbody>
                  {pack.areas.slice(0, 14).map((a) => (
                    <tr key={`${a.field}/${a.module}`} className="border-b border-border/50">
                      <td className={`py-1.5 pr-2 font-mono ${a.match ? "font-semibold text-foreground" : "text-muted"}`}>{a.module}</td>
                      <td className="px-2 text-muted">{a.field}</td>
                      <td className="px-2">{a.people.join(", ") || "-"}</td>
                      <td className="px-2 tabular-nums text-muted">{day(a.last)}</td>
                      <td className="px-2 font-mono text-[11px] text-muted">{a.files.slice(0, 2).map((f) => f.split("/").pop()).join(", ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="grid gap-4 border-t border-border px-3 py-3 sm:grid-cols-2">
            <div>
              <h4 className="text-xs font-medium">지금까지 한 일</h4>
              <p className="mt-1 text-xs text-muted">
                {day(pack.history.since)}부터 커밋 {pack.history.commits}개 · {pack.history.people.join(", ") || "-"} · AI와 함께 {pack.history.aiShare}%
              </p>
              <ul className="mt-1.5 space-y-0.5 text-xs text-muted">
                {pack.history.chapters.map((c, i) => (
                  <li key={i}>
                    · {c.title}
                  </li>
                ))}
                {pack.history.openHandoffs.map((h, i) => (
                  <li key={`h${i}`} className={h.forMe ? "text-foreground" : ""}>
                    · 인계 {h.title} ({h.author}){h.forMe ? " · 이 사람에게 넘김" : ""}
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h4 className="text-xs font-medium">꼭 지킬 것</h4>
              <ul className="mt-1.5 space-y-0.5 text-xs text-muted">
                {pack.rules.map((r, i) => (
                  <li key={i}>· {r}</li>
                ))}
                {pack.history.decisions.slice(0, 5).map((d, i) => (
                  <li key={`d${i}`}>· {d}</li>
                ))}
              </ul>
            </div>
          </div>
        </section>
      )}

      {!openId && areas.length > 0 && (
        <section className="card px-3 py-3">
          <h4 className="text-xs font-medium">누가 어디를 잘 아나</h4>
          <ul className="mt-1.5 grid gap-x-4 gap-y-0.5 text-xs text-muted sm:grid-cols-2">
            {areas.slice(0, 12).map((a) => (
              <li key={`${a.field}/${a.module}`}>
                <span className="font-mono text-foreground">{a.module}</span> · {a.people.join(", ") || "-"}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
