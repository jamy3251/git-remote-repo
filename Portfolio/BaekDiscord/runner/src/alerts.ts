import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { writeJsonAtomic } from "./store/files.js";
import type { AlertRecord } from "./protocol.js";
import type { SendResult } from "./notify.js";

/**
 * 꼭 닿아야 하는 알림: an urgent alert is not "sent and forgotten".
 *
 * Flow's most common complaint was alerts that never came and nobody noticed. Here every urgent alert
 * is kept with each channel's result, shown on the dashboard until a person marks it seen, sent again
 * once if nobody did within RESEND_MS, and goes out even when routine "done" messages are turned off.
 * With no messenger set up the record still exists, so the dashboard is never silently empty.
 */

export const RESEND_MS = 15 * 60_000;
const KEEP = 200;

export class AlertBook {
  private list: AlertRecord[] = [];
  private timer: NodeJS.Timeout | null = null;

  constructor(private o: { file: string; send: (text: string) => Promise<SendResult[]>; channels: () => number; noTimers?: boolean }) {
    try {
      this.list = (JSON.parse(fs.readFileSync(o.file, "utf8")) as AlertRecord[]).slice(-KEEP);
    } catch {
      this.list = [];
    }
    if (!o.noTimers) {
      this.timer = setInterval(() => void this.tick(), 60_000);
      this.timer.unref();
    }
  }

  private save(): void {
    this.onChange?.();
    try {
      writeJsonAtomic(this.o.file, this.list.slice(-KEEP), { indent: 0 });
    } catch {
      /* memory still holds it */
    }
  }

  /** Called whenever the list changed, so open dashboards can read it again. */
  onChange?: () => void;

  all(): AlertRecord[] {
    return [...this.list].reverse();
  }

  open(): AlertRecord[] {
    return this.all().filter((a) => !a.ackedAt);
  }

  private async deliver(a: AlertRecord, prefix = ""): Promise<void> {
    if (!this.o.channels()) return;
    const results = await this.o.send(`${prefix}[DevHub ${a.level === "high" ? "급함" : "알림"}] ${a.text}`).catch((e: Error) => [{ channel: "all", ok: false, error: e.message }]);
    const at = Date.now();
    a.sends = results.map((r) => ({ channel: r.channel, ok: r.ok, error: r.error, at }));
  }

  /** Raise an alert. The same key while an earlier one is still unseen is not sent again. */
  async raise(key: string, level: AlertRecord["level"], text: string, now = Date.now()): Promise<AlertRecord> {
    const same = this.list.find((a) => a.key === key && !a.ackedAt);
    if (same) return same;
    const a: AlertRecord = { id: `al-${randomUUID().slice(0, 8)}`, key, level, text: text.slice(0, 500), at: now, sends: [], resent: 0, ackedAt: null, ackedBy: null };
    this.list.push(a);
    this.onChange?.(); // the dashboard shows it now, not after the messengers answered
    await this.deliver(a);
    this.save();
    return a;
  }

  ack(id: string | "all", by: string, now = Date.now()): number {
    let n = 0;
    for (const a of this.list)
      if (!a.ackedAt && (id === "all" || a.id === id)) {
        a.ackedAt = now;
        a.ackedBy = by.slice(0, 60);
        n++;
      }
    if (n) this.save();
    return n;
  }

  /** Closes the open alert with this key: what it asked for has happened. */
  ackKey(key: string, by: string, now = Date.now()): number {
    const a = this.list.find((x) => x.key === key && !x.ackedAt);
    return a ? this.ack(a.id, by, now) : 0;
  }

  /** Unseen high alerts go out once more; failed channels are retried with it. */
  async tick(now = Date.now()): Promise<number> {
    let n = 0;
    for (const a of this.list) {
      if (a.ackedAt || a.level !== "high" || a.resent >= 1 || now - a.at < RESEND_MS) continue;
      a.resent += 1;
      await this.deliver(a, "다시 알림 ");
      n++;
    }
    if (n) this.save();
    return n;
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
