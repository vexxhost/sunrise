import { describe, expect, it } from "vitest";

import type { SecurityGroup } from "@/types/openstack";
import { planInstanceSecurityGroupChanges } from "./instance-security-group-plan";

const group = (id: string, name = id): SecurityGroup => ({
  id,
  name,
  description: "",
  project_id: "project",
  tenant_id: "project",
  created_at: "",
  updated_at: "",
  revision_number: 1,
  security_group_rules: [],
  tags: [],
});

describe("server-wide security group plan", () => {
  it("only sends selections that still differ from the verified port policy", () => {
    const groups = [
      group("already-added"),
      group("untouched"),
      group("remove"),
      group("add"),
    ];
    const ports = [
      { security_groups: ["already-added", "remove"] },
      { security_groups: ["already-added", "remove"] },
    ];
    const plan = planInstanceSecurityGroupChanges(groups, ports, {
      "already-added": true,
      untouched: false,
      remove: false,
      add: true,
    });

    expect(plan.changes).toEqual([
      { group: groups[2], apply: false },
      { group: groups[3], apply: true },
    ]);
    expect(plan.unavailableIds.size).toBe(0);
    expect(plan.rows.map(({ checked, changed }) => [checked, changed])).toEqual(
      [
        [true, false],
        [false, false],
        [false, true],
        [true, true],
      ],
    );
  });

  it("rejects mixed, removed and duplicate-name selections without discarding other choices", () => {
    const groups = [
      group("mixed"),
      group("duplicate-a", "duplicate"),
      group("duplicate-b", "duplicate"),
      group("safe"),
    ];
    const plan = planInstanceSecurityGroupChanges(
      groups,
      [{ security_groups: ["mixed", "mixed"] }, { security_groups: [] }],
      { mixed: true, "duplicate-a": true, missing: false, safe: true },
    );
    expect(plan.changes).toEqual([{ group: groups[3], apply: true }]);
    expect(plan.unavailableIds).toEqual(
      new Set(["mixed", "duplicate-a", "missing"]),
    );
    expect(plan.rows[0]).toMatchObject({
      count: 1,
      checked: "indeterminate",
      changed: false,
    });
  });

  it("does not produce a change without an attached interface", () => {
    const plan = planInstanceSecurityGroupChanges([group("add")], [], {
      add: true,
    });
    expect(plan.changes).toEqual([]);
    expect(plan.unavailableIds).toEqual(new Set(["add"]));
  });
});
