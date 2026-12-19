import fs from "node:fs";
import path from "node:path";
import { redactSecrets } from "./security.js";

/**
 * One missed error must not take every session down with it. What nobody caught is written to
 * `.data/crash.log`, told once, and the runner goes on. Only a storm of them (something is really broken)
 * ends the process, so the starter can bring up a fresh one.
 */
export const STORM_COUNT = 10;
export const STORM_MS = 60_000;
const LOG_MAX = 1024 * 1024;

export class CrashGuard {
  private times: number[] = [];
  private told = new Set<string>();

  constructor(private o: { file: string; tell: (text: string) => void; die: () => void; now?: () => number }) {}

  caught(kind: string, err: unknown): void {
    const now = this.o.now?.() ?? Date.now();
    const e = err instanceof Error ? err : new Error(String(err));
    const text = redactSecrets(e.stack ?? e.message);
    try {
      fs.mkdirSync(path.dirname(this.o.file), { recursive: true });
      if (fs.existsSync(this.o.file) && fs.statSync(this.o.file).size > LOG_MAX) fs.renameSync(this.o.file, `${this.o.file}.1`);
      fs.appendFileSync(this.o.file, `${new Date(now).toISOString()} ${kind}\n${text}\n\n`);
    } catch {
      /* a full disk must not stop the guard */
    }
    const key = e.message.slice(0, 120);
    if (!this.told.has(key) && this.told.size < 50) {
      this.told.add(key);
      try {
        this.o.tell(redactSecrets(key));
      } catch {
        /* telling is a courtesy */
      }
    }
    this.times = [...this.times.filter((t) => now - t < STORM_MS), now];
    if (this.times.length >= STORM_COUNT) this.o.die();
  }

  install(): void {
    process.on("uncaughtException", (e) => this.caught("uncaughtException", e));
    process.on("unhandledRejection", (e) => this.caught("unhandledRejection", e));
  }
}
