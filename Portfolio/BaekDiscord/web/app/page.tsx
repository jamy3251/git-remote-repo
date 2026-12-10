import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";

export const metadata: Metadata = {
  title: "DevHub: AI 코딩 에이전트 관제와 팀 인계",
  description: "여러 AI 코딩 에이전트를 PC에서 돌려 두고 폰과 메신저로 받아 보며, 세션이 끝나면 인계 기록을 남겨 다음 사람의 AI가 이어받게 하는 도구",
};

const problems = [
  { title: "어느 창이 멈췄는지 모릅니다", body: "에이전트를 서너 개 띄우면 그중 하나는 권한 확인에서 멈춰 있습니다. 창을 하나씩 넘겨 봐야 알 수 있습니다." },
  { title: "자리를 비우면 그대로 섭니다", body: "y 한 번이면 될 일이 사람을 기다리며 한 시간씩 지나갑니다. 돌아와서야 압니다." },
  { title: "같은 폴더를 둘이 고칩니다", body: "세션 두 개가 같은 파일을 건드리면 변경이 섞입니다. 누가 무엇을 바꿨는지 가리기 어렵습니다." },
  { title: "앞사람이 한 일이 이어지지 않습니다", body: "세션이 끝나면 왜 그렇게 정했는지, 무엇을 해 봤다가 버렸는지가 사라집니다. 다음 사람의 AI는 처음부터 다시 추측하고 같은 실수를 반복합니다." },
];

const features = [
  {
    title: "한 화면 관제",
    body: "작업 중, 입력 대기, 오류, 완료를 세션마다 보여 줍니다. Claude Code는 hook으로 상태를 받아 '확정'으로, 나머지는 출력으로 읽어 '추정'으로 표시합니다.",
  },
  {
    title: "폰에서 답하기",
    body: "터널을 열고 QR을 찍으면 폰에서 같은 화면이 열립니다. 승인, 번호 선택, Esc를 버튼으로 보내고 터미널도 그대로 봅니다.",
  },
  {
    title: "메신저로 진행 알림",
    body: "세션이 시작될 때, 답을 기다릴 때, 끝났을 때 카카오톡(나에게 보내기), 텔레그램, 디스코드로 알려 줍니다. 실행 중에는 정해 둔 간격으로 진행 상황을 묶어 보냅니다.",
  },
  {
    title: "슈퍼바이저 제안",
    body: "멈춘 화면을 읽고 보낼 답을 제안합니다. 정책을 자율로 두면 안전한 답은 직접 보냅니다. 삭제나 강제 푸시 같은 위험한 명령은 항상 사람에게 올립니다.",
  },
  {
    title: "같은 폴더 경고",
    body: "실행 중인 세션과 같은 폴더, 상위 폴더, 하위 폴더에서 새 세션을 시작하려 하면 먼저 알려 주고 기존 세션을 열지 물어봅니다.",
  },
  {
    title: "작업 내역과 교차검증",
    body: "끝난 세션마다 바뀐 파일과 줄 수, 요약을 남깁니다. 원하면 다른 AI가 읽기 전용으로 결과를 검토하고 통과 여부를 돌려줍니다.",
  },
];

const handoffRecord = {
  file: ".devhub/handoffs/20261127-1746-kim-9d0ac6b3.md",
  title: "환불 금액을 원 단위 정수로 (1원 미만 내림)",
  meta: "kim · api · claude-print",
  sections: [
    { label: "결정과 이유", items: ["내림 선택: 부분 환불을 여러 번 해도 합계가 결제 금액을 넘지 않음", "버린 대안, 반올림: 1001원을 50%씩 두 번 환불하면 1002원이 됨"] },
    { label: "실패한 시도", items: ["그냥 내리면 100 × 0.57이 56원이 됨. 소수 6자리에서 먼저 정리해야 함"] },
    { label: "남은 일", items: ["호출하는 쪽에 누적 환불 상한이 있는지 확인"] },
  ],
};

const messages = [
  { time: "14:02", lines: ["[DevHub] 시작: 결제 모듈 테스트 보강", "폴더: shop-api · claude","목표: 환불 경로 테스트 추가"] },
  { time: "14:19", lines: ["[DevHub] 로그인 화면 리팩터링 (claude)", "입력 대기: 파일 3개를 바꾸는 확인 질문"] },
  { time: "14:30", lines: ["[DevHub] 진행 상황 14:30", "작업 중 2 · 입력 대기 1", "- 로그인 화면 리팩터링: 입력 대기, 권한 확인 필요 (28분째)", "- 결제 모듈 테스트 보강: 작업 중 (28분째)"] },
  { time: "14:41", lines: ["[DevHub] 완료: 결제 모듈 테스트 보강", "39분 · 파일 4개 (+212 −18)", "환불 경로 테스트 6개 추가, 전체 통과."] },
];

const steps = [
  { n: "1", title: "PC에서 러너를 켭니다", body: "러너가 Claude Code, Codex, 셸 세션을 띄우고 화면을 읽습니다. 코드는 PC 밖으로 나가지 않습니다." },
  { n: "2", title: "관제 화면에서 지시합니다", body: "폴더를 고르고 할 일을 적으면 에이전트가 시작됩니다. 여러 개를 동시에 돌려도 한 화면에 모입니다." },
  { n: "3", title: "자리를 떠도 소식이 옵니다", body: "답이 필요하면 메신저로 알림이 오고, 폰에서 열어 답합니다. 끝나면 무엇이 바뀌었는지 함께 옵니다." },
];

const security = [
  { title: "밖에서 닿을 수 없는 기본값", body: "러너는 내 PC의 127.0.0.1에서만 받습니다. 원격은 내가 직접 연 터널로만 들어오고, 쓰지 않으면 자동으로 닫힙니다. 터널 쪽은 대시보드와 러너 API만 열립니다." },
  { title: "토큰 인증과 잠금", body: "모든 요청에 토큰이 필요하고, 비교는 시간 차로 새지 않게 합니다. 틀린 시도가 반복되면 그 주소를 잠급니다. 메신저 연동 키와 관리 토큰은 따로라서 한쪽이 새도 다른 쪽 권한은 없습니다." },
  { title: "서명된 연동", body: "메신저·인사 시스템과 주고받는 이벤트는 HMAC-SHA256 서명과 시각으로 확인합니다. 웹 AI 연결 주소의 키는 언제든 새로 만들거나 폐기할 수 있습니다." },
  { title: "비밀 값은 나가기 전에 가림", body: "API 키처럼 생긴 문자열은 알림, 판단 엔진, 이어받기 문서로 나가기 전에 가립니다. 메신저로 가는 것은 세션 이름, 상태, 바뀐 파일 수, 짧은 요약뿐이고 코드 본문은 보내지 않습니다." },
  { title: "AI가 할 수 있는 범위를 제한", body: "세션은 지정한 작업 폴더 아래에서만 열립니다. 위험한 명령의 권한 요청은 사람이 허락해야 넘어가고, 허락한 명령만 따로 목록으로 둡니다. 작업 공간(worktree)으로 띄우면 원래 폴더는 적용 전까지 그대로입니다." },
  { title: "기록은 내 PC에", body: "대화 내용, 판단 기록, 이어받기 문서는 내 PC에만 남고 git에 올라가지 않습니다. 팀과 공유하는 것은 내가 커밋하는 인계 기록뿐입니다." },
];

const limits = [
  "팀 계정·역할별 권한은 아직 없습니다. 팀원은 각자 자기 PC의 러너를 쓰고, 인계 기록만 git으로 공유합니다.",
  "보안 시험은 Windows에서 했습니다. macOS와 Linux는 아직 확인하지 못했습니다.",
  "토큰을 가진 사람은 이 PC에서 AI에게 일을 시킬 수 있습니다. 새었다고 생각되면 runner/.runner-token을 지우고 러너를 다시 켜면 이전 토큰은 바로 막힙니다.",
];

const tools = [
  { href: "/control", title: "관제", body: "세션 상태, 새 작업, 대화, 작업 내역, 인계 기록." },
  { href: "/products", title: "프로덕트", body: "러너 폴더 아래 프로젝트의 활동과 손볼 것." },
  { href: "/console", title: "CLI 콘솔", body: "세션 여러 개를 한 화면에 띄우고 같은 입력 보내기." },
  { href: "/compile", title: "컴파일러", body: "C, C++, Python, Java, JS, TS 실행과 채점." },
];

export default async function Home({ searchParams }: { searchParams: Promise<{ setup?: string; next?: string }> }) {
  const { setup, next } = await searchParams;
  const devLogin = process.env.NODE_ENV !== "production" && process.env.DEV_LOGIN === "1";
  return (
    <div className="mx-auto max-w-5xl">
      {setup === "github-oauth" && (
        <div className="card mb-6 border-warn/40 p-4 text-sm">
          <p className="font-medium text-warn">GitHub 로그인이 아직 설정되지 않았습니다.</p>
          <p className="mt-1 text-muted">
            팀 다이제스트 페이지는 GitHub OAuth 로그인이 필요합니다. <code className="font-mono text-foreground">web/.env.local</code>에{" "}
            <code className="font-mono text-foreground">GITHUB_CLIENT_ID</code> / <code className="font-mono text-foreground">GITHUB_CLIENT_SECRET</code>을 넣고 개발 서버를 다시 시작하세요.
            {devLogin ? (
              <>
                {" "}
                로컬 확인용으로는{" "}
                <Link className="text-accent underline" href={`/api/auth/dev?next=${encodeURIComponent(next ?? "/teams")}`}>
                  개발 로그인
                </Link>
                을 쓸 수 있습니다.
              </>
            ) : (
              <>
                {" "}
                OAuth 없이 화면만 보려면 <code className="font-mono text-foreground">DEV_LOGIN=1</code>로 개발 서버를 띄우면 개발 로그인 링크가 여기 나타납니다.
              </>
            )}
          </p>
        </div>
      )}
      <section className="pt-6 pb-12 sm:pt-12">
        <p className="mb-3 text-sm text-muted">AI 코딩 에이전트 관제와 팀 인계</p>
        <h1 className="max-w-3xl text-3xl font-semibold leading-tight tracking-tight sm:text-4xl">AI에게 맡긴 일이 멈추지 않고, 다음 사람에게 이어지게.</h1>
        <p className="mt-4 max-w-2xl text-base leading-7 text-muted">
          DevHub는 PC에서 도는 Claude Code와 Codex 세션을 한 화면에 모읍니다. 어느 세션이 멈췄는지 보여 주고, 폰과 메신저로 답하게 합니다. 세션이 끝나면 결정과 이유, 남은 일을 프로젝트에 남겨 팀원의 AI가 거기서부터 시작합니다.
        </p>
        <div className="mt-6 flex flex-wrap gap-2">
          <Link href="/control" className="btn btn-primary px-4 py-2">
            관제 열기
          </Link>
          <a href="#start" className="btn px-4 py-2">
            시작하는 방법
          </a>
        </div>
        <figure className="mt-10">
          <div className="overflow-hidden rounded-lg border border-border">
            <Image src="/promo/control-2.jpg" width={1280} height={1100} alt="관제 화면: 세션 집계, 새 작업 입력, 입력 대기 세션의 승인 버튼, 작업 내역" priority className="h-auto w-full" />
          </div>
          <figcaption className="mt-2 text-xs text-muted">데모 모드(npm run demo)의 실제 관제 화면입니다. 세션은 가짜지만 화면은 그대로입니다.</figcaption>
        </figure>
      </section>

      <section className="border-t border-border py-12">
        <h2 className="text-xl font-semibold">에이전트가 늘면 생기는 일</h2>
        <div className="mt-6 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
          {problems.map((p) => (
            <div key={p.title}>
              <h3 className="font-medium">{p.title}</h3>
              <p className="mt-2 text-sm leading-6 text-muted">{p.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="border-t border-border py-12">
        <h2 className="text-xl font-semibold">DevHub가 하는 일</h2>
        <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {features.map((f) => (
            <div key={f.title} className="card p-4">
              <h3 className="font-medium">{f.title}</h3>
              <p className="mt-2 text-sm leading-6 text-muted">{f.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="border-t border-border py-12">
        <div className="grid gap-8 lg:grid-cols-2">
          <div>
            <h2 className="text-xl font-semibold">여럿이 쓸 때: 앞사람의 일을 이어받습니다</h2>
            <p className="mt-3 text-sm leading-6 text-muted">
              세션이 끝나면 일한 AI가 한 일, 결정과 이유, 실패한 시도, 남은 일을 프로젝트 안에 파일로 남깁니다. 그 프로젝트에서 다음에 시작하는 세션은 누구의 것이든 이 기록을 먼저 읽고 시작합니다. 이미 내린 결정을 모르고 뒤집거나, 버린 방법을 다시 시도하지 않습니다.
            </p>
            <dl className="mt-5 space-y-3 text-sm">
              <div className="flex gap-3">
                <dt className="w-20 shrink-0 text-muted">공유</dt>
                <dd>기록은 저장소 안의 파일입니다. 코드와 같이 커밋하면 팀원에게 갑니다. 서버나 계정이 필요 없습니다.</dd>
              </div>
              <div className="flex gap-3">
                <dt className="w-20 shrink-0 text-muted">충돌</dt>
                <dd>세션마다 파일이 하나라서 여러 사람이 동시에 일해도 병합이 깨지지 않습니다.</dd>
              </div>
              <div className="flex gap-3">
                <dt className="w-20 shrink-0 text-muted">자리 비움</dt>
                <dd>누가 빠지면 그 사람이 남긴 일만 모아 다른 사람이 한 번에 이어받습니다.</dd>
              </div>
            </dl>
            <p className="mt-5 text-xs text-muted">
              프로젝트마다 한 번 켭니다. 저장소의 <code className="font-mono text-foreground">docs/handoff.md</code>에 규칙이 있습니다.
            </p>
          </div>
          <div className="card p-4">
            <p className="mb-3 break-all font-mono text-xs text-muted">{handoffRecord.file}</p>
            <p className="text-sm font-medium">{handoffRecord.title}</p>
            <p className="mt-0.5 text-xs text-muted">{handoffRecord.meta}</p>
            <div className="mt-3 space-y-3 text-sm">
              {handoffRecord.sections.map((sec) => (
                <div key={sec.label}>
                  <p className="text-xs font-medium">{sec.label}</p>
                  <ul className="mt-1 list-disc space-y-1 pl-4 leading-6 text-muted">
                    {sec.items.map((i) => (
                      <li key={i}>{i}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="border-t border-border py-12">
        <div className="grid gap-8 lg:grid-cols-2">
          <div>
            <h2 className="text-xl font-semibold">메신저에는 이렇게 옵니다</h2>
            <p className="mt-3 text-sm leading-6 text-muted">
              관제 화면을 열어 두지 않아도 됩니다. 세션이 시작될 때, 사람의 답을 기다릴 때, 끝났을 때 한 번씩 옵니다. 실행 중인 세션이 있으면 30분마다 진행 상황을 묶어 보내고, 간격은 바꾸거나 끌 수 있습니다.
            </p>
            <dl className="mt-5 space-y-3 text-sm">
              <div className="flex gap-3">
                <dt className="w-20 shrink-0 text-muted">카카오톡</dt>
                <dd>나에게 보내기. 한 번 로그인하면 내 채팅방으로 옵니다.</dd>
              </div>
              <div className="flex gap-3">
                <dt className="w-20 shrink-0 text-muted">텔레그램</dt>
                <dd>내 봇이 내 대화방으로 보냅니다. 소리 알림이 옵니다.</dd>
              </div>
              <div className="flex gap-3">
                <dt className="w-20 shrink-0 text-muted">디스코드</dt>
                <dd>웹훅 주소 하나로 채널에 올립니다.</dd>
              </div>
            </dl>
            <p className="mt-5 text-xs text-muted">
              설정은 환경 변수 몇 개입니다. 저장소의 <code className="font-mono text-foreground">docs/notify.md</code>에 채널별 순서가 있습니다.
            </p>
          </div>
          <div className="card p-4">
            <p className="mb-3 text-xs text-muted">알림 예시 (실제로 보내는 형식)</p>
            <ol className="space-y-3">
              {messages.map((m) => (
                <li key={m.time} className="flex items-end gap-2">
                  <div className="rounded-lg rounded-bl-sm bg-surface-2 px-3 py-2 text-sm leading-6">
                    {m.lines.map((l, i) => (
                      <p key={l} className={i === 0 ? "font-medium" : "text-muted"}>
                        {l}
                      </p>
                    ))}
                  </div>
                  <time className="shrink-0 pb-1 text-[11px] text-muted">{m.time}</time>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </section>

      <section className="border-t border-border py-12">
        <h2 className="text-xl font-semibold">쓰는 순서</h2>
        <ol className="mt-6 grid gap-6 sm:grid-cols-3">
          {steps.map((s) => (
            <li key={s.n}>
              <p className="font-mono text-sm text-accent">{s.n}</p>
              <h3 className="mt-1 font-medium">{s.title}</h3>
              <p className="mt-2 text-sm leading-6 text-muted">{s.body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="border-t border-border py-12">
        <div className="grid gap-8 sm:grid-cols-2">
          <div>
            <h2 className="text-xl font-semibold">보안</h2>
            <p className="mt-2 text-sm leading-6 text-muted">코드와 계정이 있는 내 PC를 AI에게 맡기는 도구라서, 기본값을 닫아 두고 필요한 것만 엽니다.</p>
            <ul className="mt-4 space-y-4">
              {security.map((s) => (
                <li key={s.title}>
                  <h3 className="text-sm font-medium">{s.title}</h3>
                  <p className="mt-1 text-sm leading-6 text-muted">{s.body}</p>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <h2 className="text-xl font-semibold">보안 범위와 한계</h2>
            <ul className="mt-4 list-disc space-y-2 pl-5 text-sm leading-6 text-muted">
              {limits.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      <section id="start" className="scroll-mt-6 border-t border-border py-12">
        <h2 className="text-xl font-semibold">시작하는 방법</h2>
        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          <div className="card p-4">
            <h3 className="font-medium">먼저 구경하기</h3>
            <p className="mt-2 text-sm leading-6 text-muted">Claude Code도 토큰도 필요 없습니다. 가짜 세션으로 관제 화면이 열립니다.</p>
            <pre className="mt-3 overflow-x-auto rounded-md border border-border bg-background px-3 py-2 font-mono text-sm">npm install{"\n"}npm run demo</pre>
          </div>
          <div className="card p-4">
            <h3 className="font-medium">실제로 쓰기</h3>
            <p className="mt-2 text-sm leading-6 text-muted">러너와 웹을 함께 띄웁니다. 러너 로그에 나오는 대시보드 링크로 들어가면 됩니다.</p>
            <pre className="mt-3 overflow-x-auto rounded-md border border-border bg-background px-3 py-2 font-mono text-sm">npm run dev{"\n"}devhubctl notify test</pre>
          </div>
        </div>
      </section>
      <section className="border-t border-border py-12">
        <h2 className="text-xl font-semibold">들어 있는 화면</h2>
        <ul className="mt-6 grid gap-x-8 gap-y-4 sm:grid-cols-2">
          {tools.map((t) => (
            <li key={t.href}>
              <Link href={t.href} className="group block">
                <span className="font-medium underline-offset-4 group-hover:underline">{t.title}</span>
                <span className="mt-1 block text-sm leading-6 text-muted">{t.body}</span>
              </Link>
            </li>
          ))}
        </ul>
        <p className="mt-6 text-xs text-muted">
          <Link href="/teams" className="underline underline-offset-2">
            팀 다이제스트
          </Link>
          는 2026-12-31까지 유지한 뒤 보관합니다. GitHub OAuth 설정이 필요합니다.
        </p>
      </section>
    </div>
  );
}
