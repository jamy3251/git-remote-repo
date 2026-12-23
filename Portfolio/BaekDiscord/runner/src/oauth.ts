import fs from "node:fs";
import crypto from "node:crypto";
import { writeJsonAtomic } from "./store/files.js";

/**
 * 로그인으로 연결: OAuth 2.1 for the web connector, so a web AI is added with an address that carries no key.
 *
 * claude.ai and ChatGPT register themselves (dynamic client registration), send the person's browser to the
 * authorize page, and wait. Nobody types a password there: the page shows a short code and the same code
 * reaches the person on the control screen and the messenger. When they approve on their own side the page
 * moves on, the AI trades the code for tokens (PKCE S256 only), and the MCP address opens with that token.
 * Only hashes of tokens are kept on disk.
 */

export const ACCESS_TTL_MS = 24 * 60 * 60_000;
export const REFRESH_TTL_MS = 60 * 24 * 60 * 60_000;
export const CODE_TTL_MS = 5 * 60_000;
export const PENDING_TTL_MS = 10 * 60_000;
const MAX_PENDING = 5;
const MAX_CLIENTS = 50;

export interface OAuthClient {
  id: string;
  name: string;
  redirectUris: string[];
  at: number;
}

export interface OAuthGrant {
  id: string;
  clientId: string;
  clientName: string;
  accessHash: string;
  accessExp: number;
  refreshHash: string;
  refreshExp: number;
  at: number;
  by: string;
  lastUsedAt: number | null;
  revokedAt: number | null;
}

export interface OAuthPending {
  id: string;
  clientId: string;
  clientName: string;
  redirectUri: string;
  challenge: string;
  state: string | null;
  /** Shown on the page and in the alert, so the person knows it is their own request. */
  code: string;
  at: number;
  status: "waiting" | "approved" | "denied";
  /** The redirect back to the AI, once approved. */
  redirect: string | null;
}

export type TokenResult = { ok: true; body: { access_token: string; token_type: "Bearer"; expires_in: number; refresh_token: string; scope: string } } | { ok: false; error: string; description: string };

const hash = (s: string): string => crypto.createHash("sha256").update(s).digest("hex");
const token = (): string => crypto.randomBytes(32).toString("base64url");
const s256 = (verifier: string): string => crypto.createHash("sha256").update(verifier).digest("base64url");

/** A redirect a web AI may ask for: https anywhere, plain http only back to this machine (desktop apps). */
export function redirectAllowed(u: string): boolean {
  try {
    const p = new URL(u);
    if (p.hash) return false;
    if (p.protocol === "https:") return true;
    return p.protocol === "http:" && (p.hostname === "localhost" || p.hostname === "127.0.0.1" || p.hostname === "[::1]");
  } catch {
    return false;
  }
}

export class OAuthBook {
  private clients: OAuthClient[] = [];
  private grants: OAuthGrant[] = [];
  private pending = new Map<string, OAuthPending>();
  private codes = new Map<string, { clientId: string; clientName: string; redirectUri: string; challenge: string; exp: number; by: string }>();
  private lastSave = 0;

  constructor(
    private file: string,
    private onChange: () => void = () => {},
  ) {
    try {
      const j = JSON.parse(fs.readFileSync(file, "utf8")) as { clients?: OAuthClient[]; grants?: OAuthGrant[] };
      this.clients = Array.isArray(j.clients) ? j.clients : [];
      this.grants = Array.isArray(j.grants) ? j.grants : [];
    } catch {
      /* none yet */
    }
  }

  private save(): void {
    this.lastSave = Date.now();
    try {
      writeJsonAtomic(this.file, { clients: this.clients, grants: this.grants }, { indent: 0 });
    } catch {
      /* memory still holds it */
    }
  }

  private changed(): void {
    this.save();
    this.onChange();
  }

  client(id: string): OAuthClient | null {
    return this.clients.find((c) => c.id === id) ?? null;
  }

  /** RFC 7591: a web AI introduces itself. Throws a message for an invalid_redirect_uri / invalid_client_metadata answer. */
  register(body: Record<string, unknown>, now = Date.now()): Record<string, unknown> {
    const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.filter((u): u is string => typeof u === "string") : [];
    if (!uris.length || uris.length > 5) throw new Error("redirect_uris: 1~5개가 필요합니다");
    if (!uris.every((u) => u.length <= 500 && redirectAllowed(u))) throw new Error("redirect_uris: https 주소(또는 이 PC의 http)만 받습니다");
    const name = (typeof body.client_name === "string" ? body.client_name : "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 60) || "웹 AI";
    const c: OAuthClient = { id: `c_${crypto.randomBytes(12).toString("base64url")}`, name, redirectUris: uris, at: now };
    this.clients.push(c);
    // A client that never got through is forgotten first.
    while (this.clients.length > MAX_CLIENTS) {
      const used = new Set(this.grants.filter((g) => !g.revokedAt).map((g) => g.clientId));
      const i = this.clients.findIndex((x) => !used.has(x.id));
      this.clients.splice(i >= 0 ? i : 0, 1);
    }
    this.save();
    return { client_id: c.id, client_id_issued_at: Math.floor(now / 1000), client_name: c.name, redirect_uris: uris, grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" };
  }

  private sweep(now: number): void {
    for (const [k, p] of this.pending) if (now - p.at > PENDING_TTL_MS) this.pending.delete(k);
    for (const [k, c] of this.codes) if (c.exp < now) this.codes.delete(k);
  }

  /**
   * The authorize request. `redirect` is set when the error may go back to the AI (client and redirect check out);
   * otherwise the page shows it, because sending it on would make the runner an open redirect.
   */
  begin(q: URLSearchParams, now = Date.now()): { pending: OAuthPending } | { error: string; redirect: string | null } {
    this.sweep(now);
    const c = this.client(q.get("client_id") ?? "");
    if (!c) return { error: "모르는 연결 요청입니다(client_id). 웹 AI에서 커넥터를 지우고 다시 추가해 보세요", redirect: null };
    const ru = q.get("redirect_uri") ?? (c.redirectUris.length === 1 ? c.redirectUris[0] : "");
    if (!c.redirectUris.includes(ru)) return { error: "등록하지 않은 돌아갈 주소입니다(redirect_uri)", redirect: null };
    const back = (error: string, description: string): { error: string; redirect: string } => {
      const u = new URL(ru);
      u.searchParams.set("error", error);
      u.searchParams.set("error_description", description);
      const st = q.get("state");
      if (st) u.searchParams.set("state", st);
      return { error: description, redirect: u.toString() };
    };
    if (q.get("response_type") !== "code") return back("unsupported_response_type", "response_type=code만 받습니다");
    const challenge = q.get("code_challenge") ?? "";
    if (!/^[A-Za-z0-9_-]{43,128}$/.test(challenge) || q.get("code_challenge_method") !== "S256") return back("invalid_request", "PKCE(S256)가 필요합니다");
    const open = [...this.pending.values()].filter((p) => p.status === "waiting");
    if (open.length >= MAX_PENDING) return back("temporarily_unavailable", "승인을 기다리는 요청이 너무 많습니다. 잠시 뒤에 다시 하세요");
    const p: OAuthPending = { id: crypto.randomBytes(12).toString("base64url"), clientId: c.id, clientName: c.name, redirectUri: ru, challenge, state: q.get("state")?.slice(0, 500) ?? null, code: String(crypto.randomInt(0, 1_000_000)).padStart(6, "0"), at: now, status: "waiting", redirect: null };
    this.pending.set(p.id, p);
    this.onChange();
    return { pending: p };
  }

  get(id: string): OAuthPending | null {
    return this.pending.get(id) ?? null;
  }

  /** The person's answer. Takes the request id or the six-digit code they saw. */
  answer(idOrCode: string, approve: boolean, by: string, now = Date.now()): OAuthPending | null {
    this.sweep(now);
    const p = this.pending.get(idOrCode) ?? [...this.pending.values()].find((x) => x.code === idOrCode && x.status === "waiting") ?? null;
    if (!p || p.status !== "waiting") return null;
    const u = new URL(p.redirectUri);
    if (approve) {
      const code = token();
      this.codes.set(hash(code), { clientId: p.clientId, clientName: p.clientName, redirectUri: p.redirectUri, challenge: p.challenge, exp: now + CODE_TTL_MS, by });
      u.searchParams.set("code", code);
    } else {
      u.searchParams.set("error", "access_denied");
      u.searchParams.set("error_description", "DevHub 주인이 거절했습니다");
    }
    if (p.state) u.searchParams.set("state", p.state);
    p.status = approve ? "approved" : "denied";
    p.redirect = u.toString();
    this.onChange();
    return p;
  }

  private issue(clientId: string, clientName: string, by: string, now: number, at = now): TokenResult {
    const access = token();
    const refresh = token();
    const g: OAuthGrant = { id: crypto.randomBytes(8).toString("hex"), clientId, clientName, accessHash: hash(access), accessExp: now + ACCESS_TTL_MS, refreshHash: hash(refresh), refreshExp: now + REFRESH_TTL_MS, at, by, lastUsedAt: null, revokedAt: null };
    this.grants.push(g);
    this.grants = this.grants.filter((x) => !x.revokedAt || now - x.revokedAt < 30 * 24 * 60 * 60_000).slice(-200);
    this.changed();
    return { ok: true, body: { access_token: access, token_type: "Bearer", expires_in: Math.floor(ACCESS_TTL_MS / 1000), refresh_token: refresh, scope: "mcp" } };
  }

  /** The token endpoint: authorization_code (with the PKCE verifier) or refresh_token (rotated on every use). */
  exchange(f: Record<string, string>, now = Date.now()): TokenResult {
    this.sweep(now);
    const bad = (error: string, description: string): TokenResult => ({ ok: false, error, description });
    if (f.grant_type === "authorization_code") {
      const key = hash(f.code ?? "");
      const c = this.codes.get(key);
      // Single use: gone whatever happens next.
      this.codes.delete(key);
      if (!c || c.exp < now) return bad("invalid_grant", "코드가 없거나 지났습니다");
      if (f.client_id && f.client_id !== c.clientId) return bad("invalid_grant", "다른 클라이언트의 코드입니다");
      if (f.redirect_uri && f.redirect_uri !== c.redirectUri) return bad("invalid_grant", "redirect_uri가 다릅니다");
      if (!f.code_verifier || s256(f.code_verifier) !== c.challenge) return bad("invalid_grant", "PKCE 확인에 실패했습니다");
      return this.issue(c.clientId, c.clientName, c.by, now);
    }
    if (f.grant_type === "refresh_token") {
      const h = hash(f.refresh_token ?? "");
      const g = this.grants.find((x) => x.refreshHash === h);
      if (!g || g.revokedAt || g.refreshExp < now) return bad("invalid_grant", "다시 로그인해야 합니다");
      if (f.client_id && f.client_id !== g.clientId) return bad("invalid_grant", "다른 클라이언트의 토큰입니다");
      g.revokedAt = now;
      return this.issue(g.clientId, g.clientName, g.by, now, g.at);
    }
    return bad("unsupported_grant_type", "authorization_code와 refresh_token만 받습니다");
  }

  /** The grant an MCP call's bearer token belongs to, or null. */
  check(access: string | null, now = Date.now()): OAuthGrant | null {
    if (!access) return null;
    const h = hash(access);
    const g = this.grants.find((x) => x.accessHash === h);
    if (!g || g.revokedAt || g.accessExp < now) return null;
    g.lastUsedAt = now;
    if (now - this.lastSave > 60_000) this.save();
    return g;
  }

  revoke(id: string, now = Date.now()): boolean {
    // A refresh leaves a new grant behind: revoke the whole chain of that connection (same client, same start).
    const g = this.grants.find((x) => x.id === id);
    if (!g) return false;
    for (const x of this.grants) if (x.clientId === g.clientId && x.at === g.at && !x.revokedAt) x.revokedAt = now;
    this.changed();
    return true;
  }

  revokeAll(now = Date.now()): number {
    let n = 0;
    for (const x of this.grants)
      if (!x.revokedAt) {
        x.revokedAt = now;
        n++;
      }
    if (n) this.changed();
    return n;
  }

  /** What the control screen shows: live connections (newest token of each) and requests waiting for the person. */
  view(now = Date.now()): { connections: Array<{ id: string; name: string; at: number; by: string; lastUsedAt: number | null }>; pending: Array<{ id: string; name: string; code: string; at: number }> } {
    this.sweep(now);
    const live = this.grants.filter((g) => !g.revokedAt && g.refreshExp > now);
    return {
      connections: live.map((g) => ({ id: g.id, name: g.clientName, at: g.at, by: g.by, lastUsedAt: g.lastUsedAt })).reverse(),
      pending: [...this.pending.values()].filter((p) => p.status === "waiting").map((p) => ({ id: p.id, name: p.clientName, code: p.code, at: p.at })),
    };
  }
}

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The page the person's browser lands on. It waits for their approval elsewhere, then goes back to the AI. */
export function authorizePage(o: { name: string; code: string; waitUrl: string; nonce: string } | { error: string }): string {
  const body =
    "error" in o
      ? `<h1>연결할 수 없습니다</h1><p>${esc(o.error)}</p>`
      : `<h1>${esc(o.name)}이(가) DevHub에 연결하려고 합니다</h1>
<p>확인 코드</p><p class="code">${esc(o.code)}</p>
<p>같은 코드가 DevHub 관제 화면(웹 AI 연결)과 메신저로 갔습니다. 내가 지금 연결한 게 맞으면 그쪽에서 <b>승인</b>을 누르거나, 메신저 알림에 「승인」이라고 답하세요.</p>
<p id="s" class="muted">승인을 기다리는 중…</p>
<script nonce="${o.nonce}">
(function(){var s=document.getElementById("s");var t=Date.now();
function go(){fetch(${JSON.stringify(o.waitUrl)},{cache:"no-store"}).then(function(r){return r.json()}).then(function(j){
if(j.redirect){s.textContent=j.status==="approved"?"승인됨. 돌아가는 중…":"거절됨.";location.replace(j.redirect);return}
if(j.status==="gone"){s.textContent="요청이 지났습니다. 웹 AI에서 다시 연결하세요.";return}
if(Date.now()-t>600000){s.textContent="10분이 지나 멈췄습니다. 웹 AI에서 다시 연결하세요.";return}
setTimeout(go,1500)}).catch(function(){setTimeout(go,3000)})}go()})();
</script>`;
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>DevHub 연결</title>
<style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1.25rem;color:#0f172a;line-height:1.6}h1{font-size:1.2rem}.code{font:600 2rem ui-monospace,monospace;letter-spacing:.3rem;margin:.25rem 0 1rem}.muted{color:#64748b}</style></head><body>${body}</body></html>`;
}
