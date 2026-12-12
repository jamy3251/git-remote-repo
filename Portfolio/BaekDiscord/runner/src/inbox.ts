import type { ChangeReport, GovernancePolicyInfo, InboxItem, ScoreRow } from "./protocol.js";
import { git } from "./snapshot.js";
import { approversOf } from "./report.js";

/**
 * 아침 결재함 and AI 성적표.
 *
 * Flow's "agents fix 20-30 bugs overnight and deploy" leaves the person with either blind trust or a
 * pile to read. Here nothing lands without a person, and the pile is sorted: small, low-risk, fresh
 * changes with no blocking finding can be agreed together in one pass; anything risky, protected or
 * stale must be opened. The scorecard then says, per author (AI or person), how often their changes
 * were agreed first time, sent back, rebuilt, committed and later reverted: the evidence for how much
 * to trust each one, instead of a vendor's "80% faster".
 */

export const QUICK_MAX_FILES = 5;
export const QUICK_MAX_LINES = 120;

/** Why a report cannot be agreed in a batch (null: it can). */
export function quickBlocker(r: ChangeReport, me: string, policy: GovernancePolicyInfo): string | null {
  if (r.status !== "open") return "검토 중이 아님";
  if (r.freshness && !r.freshness.fresh) return "만든 뒤 파일이 바뀜";
  if (r.risk !== "low") return r.risk === "high" ? "위험 높음" : "확인 필요 지적 있음";
  if (r.findings.some((f) => f.blocks)) return "커밋을 막는 지적 있음";
  if (r.requiredApprovals > policy.requiredApprovals) return "보호 경로를 건드림";
  if (r.files.length > QUICK_MAX_FILES) return `파일 ${r.files.length}개`;
  if (r.insertions + r.deletions > QUICK_MAX_LINES) return `${r.insertions + r.deletions}줄 바뀜`;
  if (r.author === me) return "내가 만든 보고서";
  if (r.owner === me && !policy.aiOwnerCanApprove) return "내가 맡긴 AI의 변경";
  if (r.reviews.some((v) => v.verdict === "reject")) return "반대 있음";
  if (approversOf(r).includes(me)) return "이미 동의함";
  return null;
}

export function inboxOf(rows: Array<{ root: string; project: string; reports: ChangeReport[]; me: string; policy: GovernancePolicyInfo }>): InboxItem[] {
  const out: InboxItem[] = [];
  for (const { root, project, reports, me, policy } of rows) {
    for (const r of reports) {
      if (r.status === "committed" || r.status === "superseded") continue;
      if (r.status === "approved") {
        out.push({ root, project, report: r, lane: r.freshness && !r.freshness.fresh ? "fix" : "commit", reason: r.freshness && !r.freshness.fresh ? "동의 뒤 파일이 바뀜: 다시 만들기" : "동의 받음, 커밋만 남음" });
        continue;
      }
      if (r.status === "rejected") {
        out.push({ root, project, report: r, lane: "fix", reason: "반대 있음: 고친 뒤 다시 만들기" });
        continue;
      }
      if (r.freshness && !r.freshness.fresh) {
        out.push({ root, project, report: r, lane: "fix", reason: "만든 뒤 파일이 바뀜: 다시 만들기" });
        continue;
      }
      const why = quickBlocker(r, me, policy);
      if (why === "내가 만든 보고서" || why === "이미 동의함" || why === "내가 맡긴 AI의 변경") continue;
      out.push({ root, project, report: r, lane: why ? "look" : "quick", reason: why ? `열어서 보기: ${why}` : `작고 위험 낮음(파일 ${r.files.length}개, ${r.insertions + r.deletions}줄)` });
    }
  }
  const order = { fix: 0, commit: 1, look: 2, quick: 3 } as const;
  const risk = { high: 0, mid: 1, low: 2 } as const;
  return out.sort((a, b) => order[a.lane] - order[b.lane] || risk[a.report.risk] - risk[b.report.risk] || a.report.createdAt - b.report.createdAt);
}

/** Commits that a later commit reverted ("This reverts commit <sha>."), within the last 180 days. */
export function revertedShas(root: string): Set<string> {
  const r = git(root, ["log", "--since=180.days", "--all", "--grep=This reverts commit", "--format=%B%x1e"]);
  const out = new Set<string>();
  if (!r.ok) return out;
  for (const m of r.out.matchAll(/This reverts commit ([0-9a-f]{7,40})/g)) out.add(m[1]);
  return out;
}

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return Math.round(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2);
};

export function scorecard(rows: Array<{ reports: ChangeReport[]; reverted: Set<string> }>): ScoreRow[] {
  const by = new Map<string, ScoreRow & { toCommit: number[] }>();
  for (const { reports, reverted } of rows) {
    for (const r of reports) {
      const kind: ScoreRow["kind"] = /^AI\b|AI$|관제 AI|^AI ·/.test(r.author) || r.source.kind !== "human" ? "ai" : "person";
      const s = by.get(r.author) ?? { author: r.author, kind, reports: 0, approvedFirstTime: 0, rejected: 0, rebuilt: 0, committed: 0, reverted: 0, medianToCommitMin: null, lastAt: 0, toCommit: [] };
      s.reports++;
      s.lastAt = Math.max(s.lastAt, r.createdAt);
      const rejectedOnce = r.reviews.some((v) => v.verdict === "reject");
      if (rejectedOnce) s.rejected++;
      if (r.status === "superseded") s.rebuilt++;
      if ((r.status === "approved" || r.status === "committed") && !rejectedOnce) s.approvedFirstTime++;
      if (r.committed) {
        s.committed++;
        s.toCommit.push((r.committed.at - r.createdAt) / 60_000);
        const sha = r.committed.sha;
        if ([...reverted].some((x) => sha.startsWith(x) || x.startsWith(sha))) s.reverted++;
      }
      by.set(r.author, s);
    }
  }
  return [...by.values()]
    .map(({ toCommit, ...s }) => ({ ...s, medianToCommitMin: median(toCommit) }))
    .sort((a, b) => b.reports - a.reports);
}
