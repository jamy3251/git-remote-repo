import type { Metadata } from "next";
import Link from "next/link";
import { PLANS, PLAN_FAQ, won } from "@/lib/plans";

export const metadata: Metadata = {
  title: "요금제 | DevHub",
  description: "내 PC에서 도는 관제는 무료. 여러 PC·고정 주소·꼭 닿는 알림은 Plus, 밤샘 운영은 Ultra, 팀 결재·감사·예산은 Corporation.",
};

/** One comparison row per question people actually ask when choosing. */
const ROWS: Array<{ label: string; v: Record<string, string> }> = [
  { label: "연결 PC", v: { free: "1대", plus: "3대", ultra: "제한 없음", corp: "사람마다 3대" } },
  { label: "에이전트 세션", v: { free: "제한 없음", plus: "제한 없음", ultra: "제한 없음", corp: "제한 없음" } },
  { label: "변경 보고서·결재함·저장소 규칙", v: { free: "있음", plus: "있음", ultra: "있음", corp: "팀 결재함(여러 사람 러너)" } },
  { label: "토큰·사용량 장부", v: { free: "내 PC", plus: "PC 3대 합산", ultra: "합산 + 절약 보고서", corp: "사람·프로젝트·도구별 예산" } },
  { label: "폰 접속", v: { free: "내 터널", plus: "고정 주소", ultra: "고정 주소", corp: "고정 주소 + 팀 로그인" } },
  { label: "알림", v: { free: "텔레그램·디스코드", plus: "+ 카카오톡, 재전송", ultra: "+ 카카오톡, 재전송", corp: "+ 팀 채널, 담당자 지정" } },
  { label: "관제 AI 크레딧(내 키 없을 때)", v: { free: "없음", plus: "월 3,000원어치", ultra: "월 12,000원어치", corp: "사람당 월 5,000원어치, 팀 공유" } },
  { label: "목적 맞춤 조사", v: { free: "빠르게 + 내 Claude로 깊게", plus: "+ 주 1회 자동 다시 보기", ultra: "+ 호스팅 웹 검색 월 40회", corp: "팀 공유 조사함" } },
  { label: "이야기·기여 나무", v: { free: "내 PC", plus: "공개 링크", ultra: "공개 링크", corp: "팀·분기 회고" } },
  { label: "백업", v: { free: "없음(git·파일)", plus: "암호화 5GB", ultra: "암호화 50GB, 90일 버전", corp: "1년 감사 기록 포함" } },
  { label: "SSO·SCIM·구축형", v: { free: "-", plus: "-", ultra: "-", corp: "Enterprise(견적)" } },
];

export default function Pricing() {
  return (
    <div className="mx-auto max-w-5xl">
      <section className="pt-6 pb-10 sm:pt-12">
        <p className="mb-3 text-sm text-muted">요금제 · 출시 전 제안가</p>
        <h1 className="max-w-3xl text-3xl font-semibold leading-tight tracking-tight sm:text-4xl">내 PC에서 도는 것은 무료. 서버와 팀이 필요한 것만 냅니다.</h1>
        <p className="mt-4 max-w-2xl text-base leading-7 text-muted">
          에이전트는 각자의 Claude·Codex 구독으로 돕니다. DevHub는 토큰을 되팔지 않고, 모든 한도를 숫자로 적고 남은 양을 항상 보여 줍니다. 요금제를 내려도 내 PC의 기록은 그대로입니다.
        </p>
      </section>

      <section className="grid gap-4 border-t border-border py-10 sm:grid-cols-2 lg:grid-cols-4">
        {PLANS.map((p) => (
          <div key={p.id} className={`card flex flex-col p-4 ${p.id === "plus" ? "border-accent/60" : ""}`}>
            <h2 className="text-lg font-semibold">{p.name}</h2>
            <p className="mt-0.5 text-xs text-muted">{p.who}</p>
            <p className="mt-4 text-2xl font-semibold tabular-nums">
              {p.monthly === null ? "견적" : p.monthly === 0 ? "0원" : won(p.monthly)}
              {p.unit && <span className="ml-1 text-xs font-normal text-muted">/ {p.unit}</span>}
            </p>
            {p.yearly ? <p className="text-xs text-muted">연간 결제 시 {won(p.yearly)}{p.note ? ` · ${p.note}` : ""}</p> : <p className="text-xs text-muted">계정 없이 시작</p>}
            <p className="mt-3 text-sm leading-6">{p.pitch}</p>
            <dl className="mt-3 space-y-1.5 text-xs">
              {p.limits.map((l) => (
                <div key={l.label} className="flex gap-2">
                  <dt className="w-24 shrink-0 text-muted">{l.label}</dt>
                  <dd>{l.value}</dd>
                </div>
              ))}
            </dl>
            <ul className="mt-3 list-disc space-y-1 pl-4 text-xs leading-5 text-muted">
              {p.adds.map((a) => (
                <li key={a}>{a}</li>
              ))}
            </ul>
            <div className="mt-auto pt-4">
              <Link href={p.id === "free" ? "/#start" : "/control"} className={`btn w-full justify-center ${p.id === "plus" ? "btn-primary" : ""}`}>
                {p.cta}
              </Link>
            </div>
          </div>
        ))}
      </section>

      <section className="border-t border-border py-10">
        <h2 className="text-xl font-semibold">한눈에 비교</h2>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs text-muted">
                <th className="py-2 pr-3 font-normal" />
                {PLANS.map((p) => (
                  <th key={p.id} className="px-3 py-2 font-medium text-foreground">
                    {p.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ROWS.map((r) => (
                <tr key={r.label} className="border-b border-border/60">
                  <th className="py-2 pr-3 text-left text-xs font-normal text-muted">{r.label}</th>
                  {PLANS.map((p) => (
                    <td key={p.id} className="px-3 py-2 text-xs">
                      {r.v[p.id]}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="grid gap-8 border-t border-border py-10 lg:grid-cols-[1fr_1.4fr]">
        <div>
          <h2 className="text-xl font-semibold">요금을 정한 기준</h2>
          <ul className="mt-4 space-y-3 text-sm leading-6 text-muted">
            <li>
              <span className="text-foreground">잠그지 않는다.</span> 혼자 내 PC에서 쓰는 기능은 모두 무료입니다. 관제 도구가 인수되거나 문을 닫는 일이 잦아서, 핵심은 공개하고 기록은 저장소에 둡니다.
            </li>
            <li>
              <span className="text-foreground">우리가 돈을 쓰는 곳에만 받는다.</span> 고정 주소 중계, 카카오톡 발송, 백업 저장, 팀 동기화, 호스팅 AI 호출. 그 비용에 맞춰 Plus와 Ultra를 나눴습니다.
            </li>
            <li>
              <span className="text-foreground">계량 방식은 바꾸지 않고, 남은 양은 숨기지 않는다.</span> 다른 도구에서 가장 큰 반발은 계량 방식을 바꿀 때와 남은 사용량이 보이지 않을 때 나왔습니다.
            </li>
            <li>
              <span className="text-foreground">팀 값은 국내 협업 도구 사이에.</span> 사용자당 월 1만~2만 원대인 국내 협업 도구와 해외 코드 리뷰 도구 사이에 Corporation을 두었습니다.
            </li>
          </ul>
        </div>
        <div>
          <h2 className="text-xl font-semibold">자주 묻는 것</h2>
          <dl className="mt-4 space-y-4 text-sm">
            {PLAN_FAQ.map((f) => (
              <div key={f.q}>
                <dt className="font-medium">{f.q}</dt>
                <dd className="mt-1 leading-6 text-muted">{f.a}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>
    </div>
  );
}
