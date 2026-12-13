/**
 * Where to reach each team member directly (their own Telegram chat or Discord webhook).
 *
 * The team list (.devhub/team.json) is shared through git; how to reach a person is not, so it stays in this
 * runner's data folder. A Discord webhook URL is a credential: it is masked in logs and never returned.
 */
import fs from "node:fs";
import path from "node:path";
import { RunnerError } from "./errors.js";
import { discordChannel, telegramChannel, type NotifyChannel } from "./notify.js";
import { registerExactSecret } from "./security.js";

export interface Contact {
  /** Telegram chat id (the person starts a chat with the team's bot) or @channel. */
  telegram?: string;
  /** A Discord webhook into the person's own channel. */
  discord?: string;
}

export const TELEGRAM_ID = /^(-?\d{3,20}|@[A-Za-z0-9_]{5,32})$/;
export const DISCORD_HOOK = /^https:\/\/(?:discord|discordapp)\.com\/api\/webhooks\/\d{5,25}\/[\w-]{20,100}$/;

const keyOf = (root: string, id: string) => `${path.resolve(root).toLowerCase()}#${id}`;

export class ContactBook {
  constructor(private file: string) {}

  private read(): Record<string, Contact> {
    try {
      const all = JSON.parse(fs.readFileSync(this.file, "utf8")) as Record<string, Contact>;
      for (const c of Object.values(all)) if (c.discord) registerExactSecret(c.discord);
      return all;
    } catch {
      return {};
    }
  }

  private save(all: Record<string, Contact>): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(all, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  get(root: string, id: string): Contact | null {
    return this.read()[keyOf(root, id)] ?? null;
  }

  /** Change what is given; an empty string takes that way off. */
  set(root: string, id: string, input: { telegram?: unknown; discord?: unknown }): Contact {
    const all = this.read();
    const key = keyOf(root, id);
    const c: Contact = { ...all[key] };
    if (input.telegram !== undefined) {
      const t = String(input.telegram ?? "").trim();
      if (t && !TELEGRAM_ID.test(t)) throw new RunnerError("bad_request", "텔레그램은 채팅 번호(숫자) 또는 @채널 이름입니다");
      if (t) c.telegram = t;
      else delete c.telegram;
    }
    if (input.discord !== undefined) {
      const d = String(input.discord ?? "").trim();
      if (d && !DISCORD_HOOK.test(d)) throw new RunnerError("bad_request", "디스코드는 https://discord.com/api/webhooks/... 주소입니다");
      if (d) {
        registerExactSecret(d);
        c.discord = d;
      } else delete c.discord;
    }
    if (c.telegram || c.discord) all[key] = c;
    else delete all[key];
    this.save(all);
    return c;
  }

  remove(root: string, id: string): void {
    const all = this.read();
    if (delete all[keyOf(root, id)]) this.save(all);
  }

  /** Which ways each member can be reached, without the addresses. */
  reach(root: string, ids: string[]): Record<string, string[]> {
    const all = this.read();
    const out: Record<string, string[]> = {};
    for (const id of ids) {
      const c = all[keyOf(root, id)];
      const ways = [c?.telegram ? "telegram" : "", c?.discord ? "discord" : ""].filter(Boolean);
      if (ways.length) out[id] = ways;
    }
    return out;
  }
}

/** Channels to one person. Telegram goes through the team's bot, so it needs the bot token. */
export function personalChannels(c: Contact | null, telegramToken: string | null, f: typeof fetch = fetch): NotifyChannel[] {
  const out: NotifyChannel[] = [];
  if (c?.telegram && telegramToken) out.push(telegramChannel(telegramToken, c.telegram, f));
  if (c?.discord) out.push(discordChannel(c.discord, f));
  return out;
}
