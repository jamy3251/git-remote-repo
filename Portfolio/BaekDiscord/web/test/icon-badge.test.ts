import { describe, expect, it } from "vitest";
import { iconMark, latest, smallMark, titleWithMark } from "@/lib/runner/icon-badge";

describe("icon badge", () => {
  it("shows a number for what waits, a dot for a change, nothing otherwise", () => {
    expect(iconMark({ count: 0, fresh: false })).toBe("");
    expect(iconMark({ count: 0, fresh: true })).toBe("•");
    expect(iconMark({ count: 3, fresh: true })).toBe("3");
    expect(iconMark({ count: 150, fresh: false })).toBe("99+");
  });
  it("stays readable at icon size", () => {
    expect(["•", "9", "10", "99+"].map(smallMark)).toEqual(["•", "9", "9+", "9+"]);
  });
  it("says the same in the title", () => {
    expect(titleWithMark("관제", { count: 2, fresh: false })).toBe("(2) 관제");
    expect(titleWithMark("관제", { count: 0, fresh: true })).toBe("• 관제");
    expect(titleWithMark("관제", { count: 0, fresh: false })).toBe("관제");
  });
  it("finds the newest time", () => {
    expect(latest(3, null, 9, undefined, 4)).toBe(9);
    expect(latest()).toBe(0);
  });
});
