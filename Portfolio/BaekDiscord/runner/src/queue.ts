import { randomUUID } from "node:crypto";
import type { CreateSessionRequest, QueuedJob } from "./protocol.js";

export const QUEUE_MAX = 20;

/**
 * Session requests that arrived while every slot was taken. They start in order as sessions end.
 * A job whose folder is busy (another writing session there) waits without holding up the ones behind it.
 */
export class JobQueue {
  private jobs: QueuedJob[] = [];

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
    return job;
  }

  remove(id: string): boolean {
    const before = this.jobs.length;
    this.jobs = this.jobs.filter((j) => j.id !== id);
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
        job.waiting = r.reason;
        continue;
      }
      this.remove(job.id);
      if (r.result === "started") started.push(job);
    }
    return started;
  }
}
