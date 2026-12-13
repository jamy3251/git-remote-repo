import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { a2aTask, AgentHub, agentCard, AgentKeys, callbackAllowed, openApiSpec, taskText } from "../src/agents.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-agents-"));

describe("agent keys", () => {
  it("shows a key once, stores only its hash, matches it and revokes it", () => {
    const file = path.join(dir, "agents.json");
    const keys = new AgentKeys(file);
    const { key, agent } = keys.create("Pickle");
    expect(key).toMatch(/^dha_/);
    expect(fs.readFileSync(file, "utf8")).not.toContain(key);
    expect(keys.match(key)?.name).toBe("Pickle");
    // A different last character (swapping in a fixed one would be the same key whenever the key ends in it).
    expect(keys.match(key.slice(0, -1) + (key.endsWith("x") ? "y" : "x"))).toBeNull();
    expect(keys.match("nope")).toBeNull();
    // survives a restart
    expect(new AgentKeys(file).match(key)?.uses).toBe(2);
    expect(keys.secretOf("Pickle")).toBe(crypto.createHash("sha256").update(key).digest("hex"));
    expect(keys.revoke(agent.id)).toBe(true);
    expect(keys.match(key)).toBeNull();
    expect(() => keys.create(" ")).toThrow();
  });
});

describe("agent hub", () => {
  it("completes at once when the answer started nothing", async () => {
    const hub = new AgentHub({ ask: async (t) => `답: ${t}`, sessionIds: () => [], sessionName: (id) => id });
    const t = hub.submit("bot", "지금 뭐 돌아?");
    const done = await hub.wait(t.id, 1000);
    expect(done).toMatchObject({ state: "completed", reply: "답: 지금 뭐 돌아?" });
    expect(() => hub.submit("bot", "  ")).toThrow();
    expect(hub.get(t.id, "someone-else")).toBeNull();
  });

  it("stays working until the sessions it started finish, then calls back signed", async () => {
    let ids: string[] = ["old"];
    const posts: Array<{ url: string; body: string; headers: Record<string, string> }> = [];
    const hub = new AgentHub({
      ask: async () => {
        ids = [...ids, "s1", "s2"];
        return "세션 둘을 시작했습니다";
      },
      sessionIds: () => ids,
      sessionName: (id) => `작업 ${id}`,
      post: async (url, body, headers) => {
        posts.push({ url, body, headers });
        return 200;
      },
      secretOf: () => "secret",
    });
    const t = hub.submit("Pickle", "결제 테스트 고쳐줘", { callbackUrl: "https://example.com/hook" });
    await new Promise((r) => setTimeout(r, 20));
    expect(hub.get(t.id)).toMatchObject({ state: "working" });
    expect(hub.get(t.id)!.sessions.map((s) => s.id)).toEqual(["s1", "s2"]);
    hub.sessionFinished("s1", "테스트 통과 sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ012345");
    expect(hub.get(t.id)!.state).toBe("working");
    hub.sessionFinished("s2", "문서 고침");
    expect(hub.get(t.id)!.state).toBe("completed");
    expect(taskText(hub.get(t.id)!)).toContain("[세션 s1 작업 s1] 테스트 통과");
    expect(taskText(hub.get(t.id)!)).not.toContain("ABCDEFGHIJKLMNOP");
    await new Promise((r) => setTimeout(r, 10));
    expect(posts).toHaveLength(1);
    const [, ts, sig] = posts[0].headers["x-devhub-signature"].match(/^t=(\d+),v1=([0-9a-f]{64})$/)!;
    expect(sig).toBe(crypto.createHmac("sha256", "secret").update(`${ts}.${posts[0].body}`).digest("hex"));
    expect(JSON.parse(posts[0].body).task.state).toBe("completed");
  });

  it("fails cleanly, cancels, and refuses callbacks that are not https", async () => {
    const hub = new AgentHub({ ask: async () => Promise.reject(new Error("판단 엔진 없음")), sessionIds: () => [], sessionName: (id) => id });
    const t = hub.submit("bot", "x");
    expect((await hub.wait(t.id, 1000))?.state).toBe("failed");
    expect(() => hub.submit("bot", "x", { callbackUrl: "http://evil.example/hook" })).toThrow(/https/);
    expect(callbackAllowed("http://127.0.0.1:9/h")).toBe(true);
    const slow = new AgentHub({ ask: () => new Promise(() => {}), sessionIds: () => [], sessionName: (id) => id });
    const s = slow.submit("bot", "오래");
    expect(slow.cancel(s.id, "bot").state).toBe("canceled");
  });

  it("speaks A2A shapes and describes itself", () => {
    const hub = new AgentHub({ ask: async () => "ok", sessionIds: () => [], sessionName: (id) => id });
    const t = hub.submit("bot", "hi");
    const a = a2aTask(t);
    expect(a).toMatchObject({ kind: "task", id: t.id, status: { state: "submitted" }, history: [{ role: "user", parts: [{ kind: "text", text: "hi" }] }] });
    expect(agentCard("https://x.ngrok.dev")).toMatchObject({ url: "https://x.ngrok.dev/runner/a2a", preferredTransport: "JSONRPC" });
    expect(Object.keys(openApiSpec("https://x").paths)).toEqual(["/ask", "/tasks/{id}", "/status"]);
  });
});
