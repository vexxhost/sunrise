import { describe, expect, it } from "vitest";

import {
  portSecurityGroupIdsPatch,
  togglePortSecurityGroupId,
  unresolvedPortSecurityGroupIds,
} from "./neutron-port-security-group-draft";

const attached = "d647233a-6ad4-4314-9d06-cb6e83186982";
const unresolved = "836A3687-DF17-45A3-8233-DD6F15087A74";
const added = "5a64cc14-f772-4a05-8d46-aead8bcd7ecd";

describe("port security group drafts", () => {
  it("keeps unavailable IDs once with their original spelling", () => {
    expect(
      unresolvedPortSecurityGroupIds(
        [{ id: attached }],
        [attached.toUpperCase(), unresolved, unresolved.toLowerCase()],
      ),
    ).toEqual([unresolved]);
  });

  it("resolves an attachment by case-insensitive ID when the catalog loads", () => {
    expect(unresolvedPortSecurityGroupIds([], [unresolved])).toEqual([
      unresolved,
    ]);
    expect(
      unresolvedPortSecurityGroupIds(
        [{ id: unresolved.toLowerCase() }],
        [unresolved],
      ),
    ).toEqual([]);
  });

  it("omits a patch on unrelated edits even if IDs differ in order or case", () => {
    expect(
      portSecurityGroupIdsPatch(
        [attached, unresolved],
        [unresolved.toLowerCase(), attached.toUpperCase()],
        false,
      ),
    ).toBeUndefined();
  });

  it("preserves unresolved attachments when adding or removing known groups", () => {
    const selection = [attached, unresolved];
    const next = togglePortSecurityGroupId(selection, added, true);
    expect(togglePortSecurityGroupId(next, added.toUpperCase(), true)).toBe(
      next,
    );
    expect(
      portSecurityGroupIdsPatch(
        selection,
        togglePortSecurityGroupId(next, attached.toUpperCase(), false),
        false,
      ),
    ).toEqual([unresolved, added]);
  });

  it("clears existing attachments only for a deliberate disable", () => {
    const selection = [attached, unresolved];
    expect(portSecurityGroupIdsPatch(selection, selection, true)).toEqual([]);
    expect(portSecurityGroupIdsPatch([], [added], true)).toBeUndefined();
    expect(
      portSecurityGroupIdsPatch(selection, selection, false),
    ).toBeUndefined();
  });
});
