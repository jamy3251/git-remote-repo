import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ContactBook, personalChannels } from "../src/contacts.js";
import { personalNote } from "../src/team.js";
import { redactSecrets } from "../src/security.js";
import type { OnboardingPack } from "../src/protocol.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-contacts-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("contacts", () => {
  const hook = "https://discord.com/api/webhooks/987654321/ZYXWVUTSRQPONMLKJIHGFEDCBA_98765";

  it("checks the address, keeps it per project, masks a webhook, and an empty value takes it off", () => {
    const book = new ContactBook(path.join(dir, "contacts.json"));
    expect(() => book.set("/a", "x", { telegram: "hello" })).toThrow(/텔레그램/);
    expect(() => book.set("/a", "x", { discord: "https://example.com/api/webhooks/1/2" })).toThrow(/디스코드/);
    book.set("/a", "x", { telegram: "-100123456", discord: hook });
    book.set("/a", "y", { telegram: "@team_channel" });
    expect(book.reach("/a", ["x", "y", "z"])).toEqual({ x: ["telegram", "discord"], y: ["telegram"] });
    expect(book.reach("/b", ["x"])).toEqual({});
    expect(redactSecrets(`posting to ${hook}`)).not.toContain("ZYXW");
    book.set("/a", "x", { discord: "" });
    expect(new ContactBook(path.join(dir, "contacts.json")).get("/a", "x")).toEqual({ telegram: "-100123456" });
    book.set("/a", "x", { telegram: "" });
    expect(book.get("/a", "x")).toBeNull();
  });

  it("telegram needs the team bot's token; discord does not", () => {
    expect(personalChannels({ telegram: "123456" }, null).map((c) => c.name)).toEqual([]);
    expect(personalChannels({ telegram: "123456", discord: hook }, "bot-token-123").map((c) => c.name)).toEqual(["telegram", "discord"]);
    expect(personalChannels(null, "t")).toEqual([]);
  });

  it("the note to the person fits one message, cut at a whole line, and says where the rest is", () => {
    const pack = {
      project: "shop",
      member: { id: "jieun", name: "지은" },
      buddy: "민수",
      guide: Array.from({ length: 80 }, (_, i) => `- 할 일 ${i} ${"가".repeat(30)}`).join("\n"),
      firstTasks: [{ kind: "read", title: "README 읽기", why: "" }],
    } as unknown as OnboardingPack;
    const note = personalNote(pack);
    expect(note.length).toBeLessThanOrEqual(1850);
    expect(note.startsWith("지은님, shop에 오신 걸 환영합니다. 버디는 민수입니다.")).toBe(true);
    expect(note).toContain("…");
    expect(note.endsWith("전체 안내: 저장소의 .devhub/onboarding/jieun.md")).toBe(true);
    const short = personalNote({ ...pack, guide: "## 지금\n- 결제 작업 중" });
    expect(short).toContain("## 첫 할 일\n- README 읽기");
    expect(short).not.toContain("…");
  });
});
