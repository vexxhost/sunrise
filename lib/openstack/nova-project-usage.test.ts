import { describe, expect, it } from "vitest";
import { defaultNovaUsageRange, parseNovaUsageRange } from "./nova-project-usage";

const now = new Date("2026-12-10T07:15:00.678Z");

describe("Nova usage dates", () => {
  it("defaults to the most recent seven complete UTC days", () => {
    expect(defaultNovaUsageRange(now)).toEqual({ from: "2026-12-03", through: "2026-12-09" });
  });

  it("includes the complete selected end day and supports a same-day report", () => {
    expect(parseNovaUsageRange({ from: "2026-12-01", through: "2026-12-01" }, now))
      .toEqual({ start: "2026-12-01T00:00:00", end: "2026-12-02T00:00:00" });
  });

  it("freezes an in-progress day at the current UTC second", () => {
    expect(parseNovaUsageRange({ from: "2026-12-08", through: "2026-12-10" }, now))
      .toEqual({ start: "2026-12-08T00:00:00", end: "2026-12-10T07:15:00" });
  });

  it.each([
    ["2026-02-29", "2026-12-01", /valid UTC/],
    ["2026-12-08", "2026-12-07", /on or after/],
    ["2026-12-08", "2026-12-11", /no later than today/],
    ["2026-09-01", "2026-12-10", /at most 93/],
  ])("rejects dates outside the contract: %s through %s", (from, through, error) => {
    expect(parseNovaUsageRange({ from, through }, now)).toEqual({ error: expect.stringMatching(error) });
  });
});
