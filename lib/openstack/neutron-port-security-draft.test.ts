import { describe, expect, it } from "vitest";

import {
  portSecurityAttachmentDraft,
  portSecurityGroupIdsPatch,
  portSecurityGroupSelectionIssue,
  togglePortSecurityGroupId,
  unresolvedPortSecurityGroupIds,
} from "./neutron-port-security-draft";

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
      ),
    ).toEqual([unresolved, added]);
  });

  it("omits a group patch when security stays off, even if a draft was entered", () => {
    const selection = portSecurityAttachmentDraft([added], {
      wasEnabled: false,
      enabled: false,
    });
    expect(portSecurityGroupIdsPatch([], selection)).toBeUndefined();
    expect(portSecurityGroupIdsPatch([unresolved], selection)).toBeUndefined();
  });
});

describe("new port security group submission", () => {
  const catalog = [{ id: attached }];

  it("does not require a catalog when no groups will be sent", () => {
    expect(
      portSecurityGroupSelectionIssue(undefined, [], {
        loading: true,
        failed: false,
      }),
    ).toBeUndefined();
    expect(
      portSecurityGroupSelectionIssue([], [], { loading: false, failed: true }),
    ).toBeUndefined();
  });

  it("does not submit selected groups from a failed or pending lookup", () => {
    expect(
      portSecurityGroupSelectionIssue([attached], catalog, {
        loading: false,
        failed: true,
      }),
    ).toBe("lookup-failed");
    expect(
      portSecurityGroupSelectionIssue([attached], [], {
        loading: true,
        failed: false,
      }),
    ).toBe("lookup-pending");
  });

  it("accepts verified group IDs, but not a group that left the catalog", () => {
    const ready = { loading: false, failed: false };
    expect(
      portSecurityGroupSelectionIssue([attached.toUpperCase()], catalog, ready),
    ).toBeUndefined();
    expect(
      portSecurityGroupSelectionIssue([attached, unresolved], catalog, ready),
    ).toBe("not-in-catalog");
  });
});

describe("port security attachment submission", () => {
  const pairs = [{ ipAddress: "192.0.2.9", macAddress: "" }];

  it("ignores an address pair draft if security starts and ends off", () => {
    expect(
      portSecurityAttachmentDraft(pairs, { wasEnabled: false, enabled: false }),
    ).toBeUndefined();
    expect(
      portSecurityAttachmentDraft(pairs, { wasEnabled: false, enabled: true }),
    ).toBe(pairs);
  });

  it("clears existing attachments when disabling security", () => {
    const security = { wasEnabled: true, enabled: false };
    const groupDraft = portSecurityAttachmentDraft([attached, added], security);
    expect(portSecurityGroupIdsPatch([attached], groupDraft)).toEqual([]);
    expect(portSecurityGroupIdsPatch([], groupDraft)).toBeUndefined();
    expect(portSecurityAttachmentDraft(pairs, security)).toEqual([]);
  });
});
