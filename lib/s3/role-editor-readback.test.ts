import { describe, expect, it } from "vitest";
import type { AccessRoleDetailsResult } from "@/lib/s3/role-actions";
import { roleEditorReadback } from "@/lib/s3/role-editor-readback";

const role: Extract<AccessRoleDetailsResult, { ok: true }> = {
  ok: true,
  roleName: "ExampleRole",
  roleArn: "arn:aws:iam::RGW1:role/ExampleRole",
  path: "/",
  id: "original-role-id",
  description: null,
  createdAt: null,
  maxSessionDuration: 3600,
  tagsAvailable: true,
  tagsListingComplete: true,
  tags: [],
  assumeRolePolicy: "{}",
  inlinePoliciesAvailable: true,
  inlinePolicies: [{ name: "ExamplePolicy", document: "{}" }],
  attachedPoliciesAvailable: true,
  attachedPolicies: [],
  warnings: [],
  isActiveRole: false,
};

describe("role editor readback", () => {
  it("does not apply role details for a replacement with the same name", () => {
    expect(
      roleEditorReadback(
        role,
        { ...role, id: "another-role" },
        {
          draft: "tags",
          confirmed: true,
        },
      ),
    ).toBe("replacement");
  });

  it("keeps the existing editor when the saved section cannot be read", () => {
    expect(
      roleEditorReadback(
        role,
        { ...role, maxSessionDuration: null },
        {
          draft: "duration",
          confirmed: true,
        },
      ),
    ).toBe("retry");
    expect(
      roleEditorReadback(
        role,
        { ...role, tagsAvailable: true, tagsListingComplete: false },
        {
          draft: "tags",
          confirmed: false,
        },
      ),
    ).toBe("retry");
    expect(
      roleEditorReadback(
        role,
        { ...role, assumeRolePolicy: null },
        {
          draft: "trust-policy",
          confirmed: true,
        },
      ),
    ).toBe("retry");
  });

  it("accepts an authoritative empty tag set even if other reads failed", () => {
    expect(
      roleEditorReadback(
        role,
        { ...role, maxSessionDuration: null },
        {
          draft: "tags",
          confirmed: true,
        },
      ),
    ).toBe("apply");
  });

  it("does not interpret unavailable policy data as removal", () => {
    const draft = { policyName: "ExamplePolicy", deleted: true as const };
    expect(
      roleEditorReadback(
        role,
        { ...role, inlinePoliciesAvailable: false, inlinePolicies: [] },
        {
          draft,
          confirmed: true,
        },
      ),
    ).toBe("retry");
    expect(roleEditorReadback(role, role, { draft, confirmed: true })).toBe(
      "retry",
    );
    expect(
      roleEditorReadback(
        role,
        { ...role, inlinePolicies: [] },
        {
          draft,
          confirmed: true,
        },
      ),
    ).toBe("apply");
    expect(roleEditorReadback(role, role, { draft, confirmed: false })).toBe(
      "apply",
    );
  });
});
