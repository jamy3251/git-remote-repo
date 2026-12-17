import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { JobBoard, LEASE_MS, NodeBook, cleanCaps, commandAllowed, nodeApi, nodeRoutes, resolveCommit, sourceOf, type NodeDeps } from "../src/nodes.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-nodes-"));
const repo = path.join(tmp, "repo");
const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...a], { cwd: repo, encoding: "utf8", windowsHide: true, stdio: "pipe" });
const CMD = "node check.mjs";
const SHA = "a".repeat(40);
const LONG = `깊은/${"d".repeat(50)}/${"e".repeat(50)}/긴이름.txt`;
const KEY = `sk-ant-api03-${"y".repeat(40)}`;

beforeAll(() => {
  fs.mkdirSync(path.join(repo, path.dirname(LONG)), { recursive: true });
  const put = (f: string, t: string) => fs.writeFileSync(path.join(repo, f), t);
  g("init", "-q");
  put(".gitignore", "ignored.txt\n");
  put("ignored.txt", "no");
  put(".env", "SECRET=1");
  put(".env.example", "SECRET=");
  put(LONG, "길다");
  put(
    "check.mjs",
    [
      `import fs from "node:fs";`,
      `console.log("files", fs.readdirSync(".").sort().join(","));`,
      `console.log("long", fs.readFileSync(${JSON.stringify(LONG)}, "utf8"));`,
      `console.log("token", process.env.DEVHUB_NODE_TOKEN ?? "없음", process.env.MY_SECRET ?? "없음");`,
      `console.log("key ${KEY}");`,
    ].join("\n"),
  );
  put("slow.mjs", "setInterval(() => console.log('tick'), 200);");
  g("add", "-A");
  g("commit", "-qm", "first");
  put("uncommitted.txt", "no");
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

function desk() {
  let now = 1_000_000;
  const book = new NodeBook(null, () => now);
  const board = new JobBoard(null, () => now);
  const add = (name: string, allow: string[] = [CMD]) => {
    const r = book.create(name, "정모");
    book.seen(r.node.id, { caps: cleanCaps({ allow }) });
    return book.get(r.node.id)!;
  };
  const job = () => board.create({ root: repo, kind: "run", sha: SHA, commands: [CMD] }, "정모");
  return { book, board, add, job, tick: (ms: number) => (now += ms) };
}

describe("spare devices", () => {
  it("keeps only the token's hash, and a revoked device is out", () => {
    const file = path.join(tmp, "nodes.json");
    const book = new NodeBook(file);
    const { node, token } = book.create("거실 노트북", "정모");
    expect(token).toMatch(/^dn_/);
    expect(fs.readFileSync(file, "utf8")).not.toContain(token);
    expect(JSON.stringify(book.list())).not.toContain("tokenHash");
    expect(new NodeBook(file).verify(token)?.id).toBe(node.id);
    expect(() => book.create("거실 노트북", "정모")).toThrow(/이미/);
    book.revoke(node.id);
    expect(book.verify(token)).toBeNull();
    expect(new NodeBook(file).verify(token)).toBeNull();
  });

  it("allows commands word for word; a beginning only when the device opted in and no shell text is added", () => {
    const caps = { allow: ["npm test && echo ok"], allowPrefix: ["npm run"] };
    expect(commandAllowed("npm test && echo ok", caps)).toBe(true);
    expect(commandAllowed("npm test", caps)).toBe(false);
    expect(commandAllowed("npm run lint", caps)).toBe(true);
    expect(commandAllowed("npm runx", caps)).toBe(false);
    for (const bad of ["npm run a; rm -rf x", "npm run a && b", "npm run $(x)", "npm run a\nb", "npm run %PATH%"]) expect(commandAllowed(bad, caps)).toBe(false);
  });

  it("gives a job only to a device that allows it, one at a time", () => {
    const { board, add, job } = desk();
    const other = add("다른 것", ["npm ci"]);
    const fit = add("맞는 것");
    const first = job();
    job();
    expect(board.lease(other)).toBeNull();
    expect(board.lease(fit)?.id).toBe(first.id);
    expect(board.lease(fit)).toBeNull();
  });

  it("takes a quiet device's job back twice, then gives up; a late answer is refused", () => {
    const { board, add, job, tick } = desk();
    const n = add("a");
    const id = job().id;
    const first = board.lease(n)!;
    tick(LEASE_MS - 1);
    expect(board.append(id, n.id, first.lease!.id, "살아 있음")).toBe(true);
    tick(LEASE_MS - 1);
    expect(board.list()[0].state).toBe("running");
    tick(2);
    expect(board.list()[0]).toMatchObject({ state: "queued", requeues: 1 });
    const second = board.lease(n)!;
    expect(second.lease!.id).not.toBe(first.lease!.id);
    expect(board.done(id, n.id, first.lease!.id, { ok: true, exitCode: 0, note: null })).toBe(false);
    tick(LEASE_MS + 1);
    board.lease(n);
    tick(LEASE_MS + 1);
    expect(board.list()[0]).toMatchObject({ state: "failed", requeues: 2 });
  });

  it("cancels, frees a revoked device's job, keeps the log's end with secrets hidden even across chunks", () => {
    const { board, add, job } = desk();
    const n = add("a");
    const a = job();
    let l = board.lease(n)!;
    board.append(a.id, n.id, l.lease!.id, `${"z ".repeat(20_000)}\n${KEY.slice(0, 15)}`);
    board.append(a.id, n.id, l.lease!.id, `${KEY.slice(15)}\n끝`);
    const log = board.get(a.id)!.log;
    expect(log.length).toBeLessThanOrEqual(20_000);
    expect(log).toContain("끝");
    expect(log).not.toContain("y".repeat(10));
    board.cancel(a.id, "정모");
    expect(board.append(a.id, n.id, l.lease!.id, "")).toBe(false);
    const b = job();
    l = board.lease(n)!;
    board.dropNode(n.id);
    expect(board.get(b.id)).toMatchObject({ state: "queued", requeues: 1 });
  });

  it("sends only tracked files, never .env, and refuses a source over the limit", async () => {
    const sha = await resolveCommit(repo, "HEAD");
    expect(g("ls-files")).toContain(".env\n");
    const tar = zlib.gunzipSync(await sourceOf(repo, sha)).toString("latin1");
    expect(tar).toContain("check.mjs");
    expect(tar).toContain(".env.example");
    expect(tar).not.toContain("ignored.txt\0");
    expect(tar).not.toContain("uncommitted");
    expect(tar).not.toContain("SECRET=1");
    await expect(sourceOf(repo, sha, 100)).rejects.toThrow(/넘어/);
    await expect(resolveCommit(repo, "--upload-pack=x")).rejects.toThrow();
  });

  it("routes: a bad token is 401, other paths are not ours, a person sees why a job waits", async () => {
    const { book, board } = desk();
    const d: NodeDeps = { book, board, resolveRoot: () => repo };
    const u = new URL("http://x/");
    const read = (v: unknown) => async () => v;
    expect((await nodeApi(d, "POST", "/nodes/agent/lease", u, read({}), "dn_wrong"))?.status).toBe(401);
    expect(await nodeApi(d, "GET", "/sessions", u, read({}), null)).toBeNull();
    expect(await nodeRoutes(d, "GET", "/sessions", u, read({}), "정모")).toBeNull();
    const made = (await nodeRoutes(d, "POST", "/nodes/jobs", u, read({ cwd: repo, kind: "run", commands: [CMD] }), "정모"))!.body as { job: { sha: string; waiting: string } };
    expect(made.job.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(made.job.waiting).toBe("켜진 기기가 없습니다");
  });

  it("end to end: the device script takes jobs over HTTP, runs them apart and reports back", async () => {
    const book = new NodeBook(null);
    const board = new JobBoard(null);
    const d: NodeDeps = { book, board, resolveRoot: () => repo };
    const { token } = book.create("시험 기기", "정모");
    const ollama = http.createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(req.url === "/api/tags" ? { models: [{ name: "tiny" }] } : { response: "로컬 답" }));
    });
    const server = http.createServer((req, res) => {
      const url = new URL(req.url!, "http://x");
      const read = async () => {
        const parts: Buffer[] = [];
        for await (const c of req) parts.push(c as Buffer);
        return JSON.parse(Buffer.concat(parts).toString("utf8") || "{}") as unknown;
      };
      void nodeApi(d, req.method!, url.pathname.replace(/^\/runner/, ""), url, read, (req.headers.authorization ?? "").replace(/^Bearer /, ""))
        .then((r) => {
          res.statusCode = r?.status ?? 404;
          res.end(r?.buffer ?? JSON.stringify(r?.body ?? {}));
        })
        .catch((e: Error) => {
          res.statusCode = 500;
          res.end(JSON.stringify({ error: e.message }));
        });
    });
    const listen = (s: http.Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as AddressInfo).port)));
    const port = await listen(server);
    const oport = await listen(ollama);
    const sha = await resolveCommit(repo, "HEAD");
    const run = board.create({ root: repo, kind: "run", sha, commands: [CMD] }, "정모");
    const ask = board.create({ root: repo, kind: "ask", prompt: "안녕?" }, "정모");
    const slow = board.create({ root: repo, kind: "run", sha, commands: ["node slow.mjs"] }, "정모");
    const dir = path.join(tmp, "node");
    const script = fileURLToPath(new URL("../bin/devhub-node.mjs", import.meta.url));
    const args = [script, "--hub", `http://127.0.0.1:${port}`, "--allow", CMD, "--allow", "node slow.mjs", "--ollama", `http://127.0.0.1:${oport}`, "--dir", dir, "--poll", "0.2", "--max-jobs", "3"];
    const p = spawn(process.execPath, args, { env: { ...process.env, DEVHUB_NODE_TOKEN: token, MY_SECRET: "보이면 안 됨" }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (x: Buffer) => (out += x.toString("utf8")));
    p.stderr.on("data", (x: Buffer) => (out += x.toString("utf8")));
    const exit = new Promise<number | null>((r) => p.on("close", r));
    try {
      await expect.poll(() => board.get(slow.id)!.log, { timeout: 40_000, interval: 200 }).toContain("tick");
      board.cancel(slow.id, "정모");
      expect(await exit, out).toBe(0);
    } finally {
      p.kill();
      server.close();
      ollama.close();
    }
    const r = board.get(run.id)!;
    expect(r, r.log + out).toMatchObject({ state: "done", exitCode: 0, ranOn: "시험 기기" });
    expect(r.log).toContain("files .env.example,.gitignore,check.mjs,slow.mjs,깊은");
    expect(r.log).toContain("long 길다");
    expect(r.log).toContain("token 없음 없음");
    expect(r.log).not.toContain("y".repeat(10));
    expect(board.get(ask.id)).toMatchObject({ state: "done", log: "로컬 답" });
    expect(fs.readdirSync(path.join(dir, "jobs"))).toEqual([]);
  }, 60_000);
});
