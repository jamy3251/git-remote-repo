import { describe, expect, it } from "vitest";
import { cleanDomain, tunnelUrlPattern } from "../src/tunnel.js";

describe("ngrok fixed domain", () => {
  it("accepts a host name only, since it goes on a command line", () => {
    expect(cleanDomain("https://my-devhub.ngrok-free.app/")).toBe("my-devhub.ngrok-free.app");
    expect(cleanDomain("devhub.example.com")).toBe("devhub.example.com");
    expect(cleanDomain("a.ngrok.app & calc")).toBeNull();
    expect(cleanDomain("x")).toBeNull();
    expect(cleanDomain("")).toBeNull();
    expect(cleanDomain(null)).toBeNull();
  });

  it("finds the fixed address in the log, and still the random ones", () => {
    const fixed = tunnelUrlPattern("devhub.example.com");
    expect('{"url":"https://devhub.example.com"}'.match(fixed)?.[0]).toBe("https://devhub.example.com");
    expect("https://devhub.example.community".match(fixed)).toBeNull();
    expect("url=https://abc.trycloudflare.com".match(tunnelUrlPattern(null))?.[0]).toBe("https://abc.trycloudflare.com");
  });
});
