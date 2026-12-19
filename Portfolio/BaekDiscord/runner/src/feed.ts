import type { Writable } from "node:stream";

/**
 * Hands a child process its input. A program that exits before reading it (signed out, bad option) breaks the
 * pipe, and an 'error' nobody listens to would take the whole runner and every session down with it. What went
 * wrong is told by the child's own output and exit code.
 */
export function feed(stdin: Writable | null | undefined, input = ""): void {
  if (!stdin) return;
  stdin.on("error", () => {
    /* EPIPE: the child is gone, its exit says why */
  });
  stdin.end(input);
}
