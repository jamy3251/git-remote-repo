import { describe, expect, it } from "vitest";
import { fillTemplate, openBlanks } from "../lib/template-vars";

describe("template blanks in the browser", () => {
  it("fills values, defaults and built-ins like the runner, and lists what is left", () => {
    const t = "{{화면}}에서 {{증상|버튼이 안 눌림}}. {{오늘}} {{폴더}}, {{시험}}";
    const out = fillTemplate(t, { 화면: "장바구니" }, { folder: "C:\\work\\shop\\", now: Date.UTC(2026, 11, 12) });
    expect(out).toBe("장바구니에서 버튼이 안 눌림. 2026-12-12 shop, {{시험}}");
    expect(openBlanks(out)).toEqual(["시험"]);
  });
});
