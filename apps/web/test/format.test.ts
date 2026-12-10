import { describe, expect, it } from "vitest";
import { label, minutes, phone, shiftLabel, when } from "@/lib/format";
import { statusTone } from "@/app/ui";

describe("format helpers", () => {
  it("shows Indian time, durations, numbers and labels", () => {
    expect(when("2026-12-10T12:30:00.000Z")).toMatch(/10 Dec.*6:00\s?pm/i);
    expect(minutes(12.4)).toBe("12 min");
    expect(minutes(90)).toBe("1.5 h");
    expect(minutes(null)).toBe("—");
    expect(label("needs_human")).toBe("needs human");
    expect(phone("919876543210")).toBe("+91 98765 43210");
    expect(phone("447700900123")).toBe("+447700900123");
    expect(shiftLabel({ site: "Bhiwandi", startsAt: "2026-12-14T03:30:00Z" })).toMatch(/^Bhiwandi, 14 Dec, 9:00\s?am$/i);
  });

  it("colours statuses", () => {
    expect(statusTone("approved")).toBe("good");
    expect(statusTone("needs_human")).toBe("bad");
    expect(statusTone("review")).toBe("warn");
    expect(statusTone("onboarding")).toBe("neutral");
  });
});
