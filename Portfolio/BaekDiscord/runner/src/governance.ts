import fs from "node:fs";
import path from "node:path";

/**
 * 통제: what a project requires before a change lands, and the runner-wide controls the overall AI
 * and the person use to hold everything still.
 *
 * - The project policy (`.devhub/governance.json`) travels with the project through git, so every
 *   teammate's runner applies the same rules: how many people must agree to a change report, which
 *   paths need more, whether a finished session's changes get a report on their own.
 * - The control state (`<dataDir>/control.json`) belongs to this PC: frozen or not (no new sessions,
 *   autonomous answers off), and the daily cost limit that freezes it on its own.
 */

export const GOVERNANCE_FILE = path.join(".devhub", "governance.json");

export interface GovernancePolicy {
  /** People other than the report's author who must agree before it can be committed. */
  requiredApprovals: number;
  /** Paths (globs from the repository top) that need `protectedApprovals` instead. */
  protectedPaths: string[];
  protectedApprovals: number;
  /** A finished session that changed files gets a change report without anyone asking. */
  autoReport: boolean;
  /** A secret-looking value in the added lines blocks the commit until it is gone. */
  blockSecrets: boolean;
  /** A deleted name still used elsewhere blocks the commit (the cross-check finds these). */
  blockDanglingRefs: boolean;
  aiOwnerCanApprove: boolean;
}

export const DEFAULT_POLICY: GovernancePolicy = {
  requiredApprovals: 1,
  protectedPaths: [".env*", "**/.env*", "**/migrations/**", "**/*.lock", "package.json", "**/package.json", ".github/**", ".devhub/governance.json"],
  protectedApprovals: 2,
  autoReport: true,
  blockSecrets: true,
  blockDanglingRefs: false,
  // On by default so one person working with AIs is not locked out; teams turn it off.
  aiOwnerCanApprove: true,
};

const clampInt = (v: unknown, lo: number, hi: number, d: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d);

export function cleanPolicy(raw: unknown): GovernancePolicy {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const paths = Array.isArray(o.protectedPaths) ? o.protectedPaths.filter((p): p is string => typeof p === "string" && !!p.trim()).map((p) => p.trim().slice(0, 200)).slice(0, 60) : DEFAULT_POLICY.protectedPaths;
  const required = clampInt(o.requiredApprovals, 0, 9, DEFAULT_POLICY.requiredApprovals);
  return {
    requiredApprovals: required,
    protectedPaths: paths,
    protectedApprovals: Math.max(required, clampInt(o.protectedApprovals, 0, 9, DEFAULT_POLICY.protectedApprovals)),
    autoReport: typeof o.autoReport === "boolean" ? o.autoReport : DEFAULT_POLICY.autoReport,
    blockSecrets: typeof o.blockSecrets === "boolean" ? o.blockSecrets : DEFAULT_POLICY.blockSecrets,
    blockDanglingRefs: typeof o.blockDanglingRefs === "boolean" ? o.blockDanglingRefs : DEFAULT_POLICY.blockDanglingRefs,
    aiOwnerCanApprove: typeof o.aiOwnerCanApprove === "boolean" ? o.aiOwnerCanApprove : DEFAULT_POLICY.aiOwnerCanApprove,
  };
}

export function readPolicy(root: string): GovernancePolicy {
  try {
    return cleanPolicy(JSON.parse(fs.readFileSync(path.join(root, GOVERNANCE_FILE), "utf8")));
  } catch {
    return { ...DEFAULT_POLICY };
  }
}

export function hasPolicyFile(root: string): boolean {
  return fs.existsSync(path.join(root, GOVERNANCE_FILE));
}

export function writePolicy(root: string, policy: unknown): GovernancePolicy {
  const p = cleanPolicy(policy);
  const file = path.join(root, GOVERNANCE_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(p, null, 2)}\n`, "utf8");
  return p;
}

/** Glob to RegExp: `**` any folders, `*` within one name, `?` one character. A pattern without `/` matches a name at any depth. */
export function globToRegExp(glob: string): RegExp {
  let g = glob.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!g.includes("/")) g = `**/${g}`;
  let re = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*" && g[i + 1] === "*") {
      const slash = g[i + 2] === "/";
      re += slash ? "(?:.*/)?" : ".*";
      i += slash ? 2 : 1;
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "i");
}

export function matchesAny(file: string, globs: string[]): string | null {
  const f = file.replace(/\\/g, "/");
  for (const g of globs) if (globToRegExp(g).test(f)) return g;
  return null;
}

/** Approvals a change touching `files` needs, and which files made it more. */
export function approvalsNeeded(policy: GovernancePolicy, files: string[]): { needed: number; protectedHits: Array<{ file: string; rule: string }> } {
  const hits: Array<{ file: string; rule: string }> = [];
  for (const f of files) {
    const rule = matchesAny(f, policy.protectedPaths);
    if (rule) hits.push({ file: f, rule });
  }
  return { needed: hits.length ? policy.protectedApprovals : policy.requiredApprovals, protectedHits: hits };
}

export interface ControlState {
  frozen: boolean;
  frozenAt: number | null;
  frozenBy: string | null;
  reason: string | null;
  /** Policies of the sessions that were running when it froze, restored on resume. */
  savedPolicies: Record<string, string>;
  /** Estimated cost per day (USD) above which the runner freezes itself. null = no limit. */
  dailyBudgetUsd: number | null;
}

const EMPTY: ControlState = { frozen: false, frozenAt: null, frozenBy: null, reason: null, savedPolicies: {}, dailyBudgetUsd: null };

export class ControlStore {
  private state: ControlState;
  constructor(private file: string) {
    let s: ControlState = { ...EMPTY };
    try {
      s = { ...EMPTY, ...(JSON.parse(fs.readFileSync(file, "utf8")) as Partial<ControlState>) };
    } catch {
      /* first run */
    }
    this.state = s;
  }
  get(): ControlState {
    return { ...this.state, savedPolicies: { ...this.state.savedPolicies } };
  }
  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.state, null, 2), "utf8");
    } catch {
      /* the state still holds in memory */
    }
  }
  freeze(by: string, reason: string, policies: Record<string, string>): ControlState {
    // Freezing twice keeps the first saved policies: those are the ones to go back to.
    this.state = { ...this.state, frozen: true, frozenAt: this.state.frozen ? this.state.frozenAt : Date.now(), frozenBy: by, reason: reason.slice(0, 200) || null, savedPolicies: this.state.frozen ? this.state.savedPolicies : policies };
    this.save();
    return this.get();
  }
  resume(): ControlState & { restore: Record<string, string> } {
    const restore = this.state.savedPolicies;
    this.state = { ...this.state, frozen: false, frozenAt: null, frozenBy: null, reason: null, savedPolicies: {} };
    this.save();
    return { ...this.get(), restore };
  }
  setBudget(usd: number | null): ControlState {
    this.state.dailyBudgetUsd = usd !== null && Number.isFinite(usd) && usd > 0 ? Math.round(usd * 100) / 100 : null;
    this.save();
    return this.get();
  }
}

/** Start of the local day of `now` (the budget is per calendar day on this PC). */
export function dayStart(now = Date.now()): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}
