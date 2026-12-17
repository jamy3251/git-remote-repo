import { describe, expect, it } from "vitest";
import { ngrokApiUrl, ngrokLogUrl, ngrokProblem } from "../src/tunnel.js";

const other = "https://someone-elses.ngrok-free.dev";
const started = (url: string, addr: string) => JSON.stringify({ lvl: "info", msg: "started tunnel", name: "command_line", addr, url });

describe("only our own tunnel's address is used (a token is put behind it)", () => {
  it("takes the address from the line that says our port was opened", () => {
    expect(ngrokLogUrl(`${started(other, "http://127.0.0.1:3900")}\n${started("https://mine.ngrok-free.dev", "http://127.0.0.1:7332")}`, 7332)).toBe("https://mine.ngrok-free.dev");
    expect(ngrokLogUrl(started("https://mine.ngrok-free.dev", "http://127.0.0.1:7332").slice(0, 60), 7332)).toBeNull();
  });
  it("never takes one out of an error", () => {
    const err = JSON.stringify({ lvl: "eror", msg: "session closed", err: `failed to start tunnel: The endpoint '${other}' is already online. ERR_NGROK_334` });
    expect(ngrokLogUrl(err, 7332)).toBeNull();
    expect(ngrokProblem(err)).toContain("다른 프로그램이 쓰고 있습니다");
  });
  it("ignores another project's ngrok on the same PC", () => {
    const body = { tunnels: [{ public_url: other, config: { addr: "http://127.0.0.1:3900" } }] };
    expect(ngrokApiUrl(body, 7332)).toBeNull();
    expect(ngrokApiUrl(body, 900)).toBeNull();
    expect(ngrokApiUrl(body, 3900)).toBe(other);
    expect(ngrokApiUrl(null, 3900)).toBeNull();
  });
});
