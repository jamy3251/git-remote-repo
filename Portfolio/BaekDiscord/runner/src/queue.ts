import { randomUUID } from "node:crypto";
import fs from "node:fs";
import type { CreateSessionRequest, QueuedJob } from "./protocol.js";
import { writeJsonAtomic } from "./store/files.js";

export const QUEUE_MAX = 20;

/**
 * Session requests that arrived while every slot was taken. They start in order as sessions end.
 * A job whose folder is busy (another writing session there) waits without holding up the ones behind it.
 * With a file, the queue survives a runner restart (a broken or missing file is an empty queue).
 */
export class JobQueue {
  private jobs: QueuedJob[] = [];

  constructor(private readonly file: string | null = null) {
    if (!file) return;
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
      if (Array.isArray(raw)) this.jobs = raw.filter((j): j is QueuedJob => !!j && typeof j === "object" && typeof (j as QueuedJob).id === "string" && !!(j as QueuedJob).req && typeof (j as QueuedJob).req.preset === "string").slice(0, QUEUE_MAX);
    } catch {
      /* no queue saved yet */
    }
  }

  private save(): void {
    if (!this.file) return;
    try {
      writeJsonAtomic(this.file, this.jobs);
    } catch {
      /* the in-memory queue still works; it just will not survive a restart */
    }
  }

  list(): QueuedJob[] {
    return this.jobs.map((j) => ({ ...j }));
  }

  get size(): number {
    return this.jobs.length;
  }

  add(req: CreateSessionRequest, now = Date.now()): QueuedJob {
    if (this.jobs.length >= QUEUE_MAX) throw new Error(`대기열이 가득 찼습니다 (${QUEUE_MAX}개)`);
    const job: QueuedJob = { id: randomUUID().slice(0, 8), req: { ...req, queue: false }, queuedAt: now, waiting: null };
    this.jobs.push(job);
    this.save();
    return job;
  }

  remove(id: string): boolean {
    const before = this.jobs.length;
    this.jobs = this.jobs.filter((j) => j.id !== id);
    if (this.jobs.length < before) this.save();
    return this.jobs.length < before;
  }

  /**
   * Try to start waiting jobs in order. `start` returns "started", "full" (no slot: stop here),
   * "busy" (this job must keep waiting, with a reason) or "failed" (drop it).
   */
  drain(start: (job: QueuedJob) => { result: "started" | "full" | "failed" } | { result: "busy"; reason: string }): QueuedJob[] {
    const started: QueuedJob[] = [];
    for (const job of [...this.jobs]) {
      const r = start(job);
      if (r.result === "full") break;
      if (r.result === "busy") {
        if (job.waiting !== r.reason) {
          job.waiting = r.reason;
          this.save();
        }
        continue;
      }
      this.remove(job.id);
      if (r.result === "started") started.push(job);
    }
    return started;
  }
}
