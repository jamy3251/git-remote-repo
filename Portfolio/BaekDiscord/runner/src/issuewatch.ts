import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { IssueItem } from "./protocol.js";
import { RunnerError } from "./errors.js";

/**
 * Issue watch (TODOS "이슈 자동 처리"): a repository's open GitHub issues with a label (default
 * `devhub`) are checked every few minutes. A new one waits for a person's yes, with the instruction
 * DevHub would give; only then does a session start. Nothing runs on an issue by itself: anyone who
 * can open an issue can write that instruction.
 */

export interface IssueWatch {
  id: string;
  cwd: string;
  label: string;
  preset: string;
  createdAt: number;
  lastScanAt: number | null;
  error: string | null;
}

export interface IssueItemWait {
  key: string;
  watch: string;
  number: number;
  title: string;
  url: string;
  prompt: string;
  status: "waiting" | "started" | "dismissed";
  sessionId: string | null;
  at: number;
}

export interface IssueWatchDeps {
  file: string | null;
  list: (cwd: string) => Promise<IssueItem[]>;
  prompt: (issue: IssueItem) => string;
  start: (w: IssueWatch, item: IssueItemWait) => string;
  notify?: (text: string) => void;
  changed?: () => void;
  now?: () => number;
}

const PRESETS = new Set(["claude-print", "codex-write", "claude", "codex"]);
const KEEP_ITEMS = 200;

export class IssueWatcher {
  private watches: IssueWatch[] = [];
  private items: IssueItemWait[] = [];
  private timer: NodeJS.Timeout | null = null;
  private scanning = false;

  constructor(private deps: IssueWatchDeps) {
    if (!deps.file) return;
    try {
      const j = JSON.parse(fs.readFileSync(deps.file, "utf8")) as { watches?: IssueWatch[]; items?: IssueItemWait[] };
      this.watches = Array.isArray(j.watches) ? j.watches : [];
      this.items = Array.isArray(j.items) ? j.items : [];
    } catch {
      /* nothing yet */
    }
  }

  private now() {
    return this.deps.now?.() ?? Date.now();
  }

  private save() {
    this.items = this.items.slice(-KEEP_ITEMS);
    if (this.deps.file) {
      try {
        fs.mkdirSync(path.dirname(this.deps.file), { recursive: true });
        fs.writeFileSync(this.deps.file, JSON.stringify({ watches: this.watches, items: this.items }, null, 1));
      } catch {
        /* keeps working in memory */
      }
    }
    this.deps.changed?.();
  }

  state() {
    return { watches: [...this.watches], items: [...this.items].reverse() };
  }

  add(cwd: string, label?: unknown, preset?: unknown): IssueWatch {
    const l = typeof label === "string" && /^[\p{L}\p{N} ._:/-]{1,40}$/u.test(label.trim()) ? label.trim() : "devhub";
    const p = typeof preset === "string" && PRESETS.has(preset) ? preset : "claude-print";
    if (this.watches.some((w) => w.cwd === cwd && w.label === l)) throw new RunnerError("bad_request", "이미 지켜보는 저장소·라벨입니다");
    if (this.watches.length >= 10) throw new RunnerError("bad_request", "지켜보기는 10개까지입니다");
    const w: IssueWatch = { id: crypto.randomUUID().slice(0, 8), cwd, label: l, preset: p, createdAt: this.now(), lastScanAt: null, error: null };
    this.watches.push(w);
    this.save();
    return w;
  }

  remove(id: string): void {
    const before = this.watches.length;
    this.watches = this.watches.filter((w) => w.id !== id);
    if (before === this.watches.length) throw new RunnerError("not_found", "그 지켜보기가 없습니다");
    this.items = this.items.filter((i) => i.watch !== id || i.status !== "waiting");
    this.save();
  }

  /** Look once at every watched repository; new labelled issues wait for a yes. */
  async scan(): Promise<number> {
    if (this.scanning) return 0;
    this.scanning = true;
    let found = 0;
    try {
      for (const w of this.watches) {
        try {
          const issues = (await this.deps.list(w.cwd)).filter((i) => i.labels.includes(w.label));
          w.error = null;
          for (const i of issues) {
            const key = `${w.id}-${i.number}`;
            if (this.items.some((x) => x.key === key)) continue;
            this.items.push({ key, watch: w.id, number: i.number, title: i.title, url: i.url, prompt: this.deps.prompt(i), status: "waiting", sessionId: null, at: this.now() });
            found += 1;
            this.deps.notify?.(`이슈 #${i.number} 승인 기다림: ${i.title} (${path.basename(w.cwd)}) — 관제 화면 맡기기 → GitHub 이슈를 그대로 맡길 때에서 시작하거나 넘기세요`);
          }
        } catch (e) {
          w.error = (e as Error).message.slice(0, 200);
        }
        w.lastScanAt = this.now();
      }
    } finally {
      this.scanning = false;
      this.save();
    }
    return found;
  }

  approve(key: string): IssueItemWait {
    const item = this.items.find((i) => i.key === key);
    if (!item) throw new RunnerError("not_found", "그 이슈가 없습니다");
    if (item.status !== "waiting") throw new RunnerError("bad_request", "이미 시작했거나 넘긴 이슈입니다");
    const w = this.watches.find((x) => x.id === item.watch);
    if (!w) throw new RunnerError("not_found", "지켜보기가 지워졌습니다");
    item.sessionId = this.deps.start(w, item);
    item.status = "started";
    this.save();
    return item;
  }

  dismiss(key: string): void {
    const item = this.items.find((i) => i.key === key);
    if (!item) throw new RunnerError("not_found", "그 이슈가 없습니다");
    item.status = "dismissed";
    this.save();
  }

  start(intervalMs: number): void {
    if (this.timer || intervalMs <= 0) return;
    this.timer = setInterval(() => void this.scan(), intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
