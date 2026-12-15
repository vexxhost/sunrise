import { describe, expect, it } from "vitest";
import {
  enabledOperatorAdvisoryGroups,
  parseOperatorAdvisoryPolicy,
} from "@/lib/operator-advisory-policy";

describe("operator advisory policy", () => {
  it("hides all advisories by default", () => {
    expect(
      enabledOperatorAdvisoryGroups(parseOperatorAdvisoryPolicy(), "RegionOne"),
    ).toEqual([]);
  });

  it("replaces the deployment setting with a region override", () => {
    const policy = parseOperatorAdvisoryPolicy({
      SUNRISE_OPERATOR_ADVISORIES: "all",
      SUNRISE_OPERATOR_ADVISORIES_REGION_ONE: " networking, Networking ",
      SUNRISE_OPERATOR_ADVISORIES_REGIONTWO: "off",
      SUNRISE_OPERATOR_ADVISORIES_REGIONTHREE: "",
      SUNRISE_OPERATOR_ADVISORIES_REGIONFOUR: undefined,
    });

    expect(enabledOperatorAdvisoryGroups(policy, "Region-One")).toEqual([
      "networking",
    ]);
    expect(enabledOperatorAdvisoryGroups(policy, "RegionTwo")).toEqual([]);
    expect(enabledOperatorAdvisoryGroups(policy, "RegionThree")).toEqual([]);
    expect(enabledOperatorAdvisoryGroups(policy, "RegionFour")).toEqual([
      "networking",
      "object-storage",
    ]);
  });

  it.each(["storage", "all,networking", "off,networking", "networking,"])(
    "rejects invalid groups: %s",
    (value) => {
      expect(() =>
        parseOperatorAdvisoryPolicy({
          SUNRISE_OPERATOR_ADVISORIES: value,
        }),
      ).toThrow("SUNRISE_OPERATOR_ADVISORIES must be off, all");
    },
  );

  it("rejects normalized duplicate region overrides", () => {
    expect(() =>
      parseOperatorAdvisoryPolicy({
        SUNRISE_OPERATOR_ADVISORIES_REGION_ONE: "all",
        SUNRISE_OPERATOR_ADVISORIES_REGION__ONE: "off",
      }),
    ).toThrow("duplicates the advisory policy for region suffix REGION_ONE");
  });
});
