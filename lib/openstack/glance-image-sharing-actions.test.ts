import { beforeEach, describe, expect, it, vi } from "vitest";

import { defaultServicePolicy } from "@/lib/service-policy";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getServicePolicy: vi.fn(),
  openstackRequest: vi.fn(),
  executeOpenStackMutation: vi.fn(),
}));

vi.mock("@/lib/session", async (original) => ({
  ...(await original<typeof import("@/lib/session")>()),
  getSession: mocks.getSession,
}));
vi.mock("@/lib/deployment-config", () => ({
  getServicePolicy: mocks.getServicePolicy,
}));
vi.mock("./request-server", () => ({
  openstackRequest: mocks.openstackRequest,
}));
vi.mock("./mutations", () => ({
  executeOpenStackMutation: mocks.executeOpenStackMutation,
}));

import {
  changeGlanceImageSharing,
  getGlanceImageSharing,
} from "./glance-image-sharing-actions";
import type { GlanceImageSharingChange } from "./glance-image-sharing";
import { OpenStackRequestError } from "./request";

const owner = { projectId: "11111111222243338444555555555555", regionId: "RegionOne" };
const recipient = { ...owner, projectId: "22222222333344448555666666666666" };
const unrelated = { ...owner, projectId: "33333333444445558666777777777777" };
const imageId = "e3dbac25-f2d4-40f3-aaee-f648dbfe7d2c";
const otherImageId = "09f8cb85-4fc7-4199-ac2f-d5ec3197738a";
const imagePath = `/v2/images/${imageId}`;
const image = {
  id: imageId,
  owner: owner.projectId,
  visibility: "shared",
  status: "active",
};
const member = {
  image_id: imageId,
  member_id: recipient.projectId,
  status: "pending",
};

function useScope(scope: typeof owner) {
  mocks.getSession.mockResolvedValue({
    ...scope,
    keystoneProjectToken: "project-token",
  });
}

describe("Glance image sharing", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useScope(owner);
    mocks.getServicePolicy.mockReturnValue(defaultServicePolicy);
    mocks.executeOpenStackMutation.mockResolvedValue({ ok: true });
  });

  it("only lists the requested image's members for its owner", async () => {
    mocks.openstackRequest
      .mockResolvedValueOnce(image)
      .mockResolvedValueOnce({
        members: [{ ...member, unrelated: "private-backend-value" }, {
          ...member, image_id: otherImageId, member_id: unrelated.projectId,
        }],
      });

    await expect(getGlanceImageSharing(owner, imageId)).resolves.toEqual({
      kind: "owner",
      members: [{ projectId: recipient.projectId, status: "pending" }],
    });
    expect(mocks.openstackRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({ path: `${imagePath}/members`, regionId: owner.regionId }),
    );
  });

  it("only reads the active project's membership for a non-owner", async () => {
    useScope(recipient);
    mocks.openstackRequest.mockResolvedValueOnce(image).mockResolvedValueOnce(member);

    await expect(getGlanceImageSharing(recipient, imageId)).resolves.toEqual({
      kind: "recipient",
      member: { projectId: recipient.projectId, status: "pending" },
    });
    expect(mocks.openstackRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({ path: `${imagePath}/members/${recipient.projectId}` }),
    );
  });

  it("does not confuse admin-visible image access with a membership grant", async () => {
    useScope(unrelated);
    mocks.openstackRequest
      .mockResolvedValueOnce(image)
      .mockRejectedValueOnce(new OpenStackRequestError(404, "Not Found"));
    await expect(getGlanceImageSharing(unrelated, imageId)).resolves.toBeNull();
    expect(mocks.openstackRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({ path: `${imagePath}/members/${unrelated.projectId}` }),
    );
  });

  it("grants a membership without changing image visibility", async () => {
    mocks.openstackRequest.mockResolvedValueOnce(image);
    const result = await changeGlanceImageSharing(owner, imageId, {
      kind: "grant",
      projectId: recipient.projectId,
    });
    expect(result.ok).toBe(true);
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledOnce();
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `${imagePath}/members`,
        method: "POST",
        body: { member: recipient.projectId },
        scope: owner,
      }),
    );
  });

  it.each(["accepted", "rejected"] as const)("sets only the recipient's own status to %s", async (status) => {
    useScope(recipient);
    mocks.openstackRequest.mockResolvedValueOnce(image).mockResolvedValueOnce(member);
    const result = await changeGlanceImageSharing(recipient, imageId, { kind: "respond", status });
    expect(result.ok).toBe(true);
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `${imagePath}/members/${recipient.projectId}`,
        method: "PUT",
        body: { status },
        scope: recipient,
      }),
    );
  });

  it("revokes a specific verified membership from the owner project", async () => {
    mocks.openstackRequest.mockResolvedValueOnce(image).mockResolvedValueOnce(member);
    await expect(changeGlanceImageSharing(owner, imageId, {
      kind: "revoke",
      projectId: recipient.projectId,
    })).resolves.toMatchObject({ ok: true });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `${imagePath}/members/${recipient.projectId}`,
        method: "DELETE",
        scope: owner,
      }),
    );
  });

  it.each(["private", "public", "community"])("does not grant access to a %s image", async (visibility) => {
    mocks.openstackRequest.mockResolvedValueOnce({ ...image, visibility });
    await expect(changeGlanceImageSharing(owner, imageId, {
      kind: "grant",
      projectId: recipient.projectId,
    })).resolves.toMatchObject({ ok: false });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("does not let an image owner respond for recipients or invite its own project", async () => {
    mocks.openstackRequest.mockResolvedValueOnce(image);
    await expect(changeGlanceImageSharing(owner, imageId, {
      kind: "respond",
      status: "accepted",
    })).resolves.toMatchObject({ ok: false });
    await expect(changeGlanceImageSharing(owner, imageId, {
      kind: "grant",
      projectId: owner.projectId,
    })).resolves.toMatchObject({ ok: false });
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(1);
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("refuses a response with an injected project before touching Glance", async () => {
    useScope(recipient);
    const request = {
      kind: "respond",
      status: "accepted",
      projectId: unrelated.projectId,
    } as GlanceImageSharingChange;
    await expect(changeGlanceImageSharing(recipient, imageId, request)).resolves.toMatchObject({
      ok: false,
      error: { code: "validation-failed" },
    });
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("refuses revoke when the API returns another image's membership", async () => {
    mocks.openstackRequest.mockResolvedValueOnce(image).mockResolvedValueOnce({
      ...member, image_id: otherImageId,
    });
    await expect(changeGlanceImageSharing(owner, imageId, {
      kind: "revoke",
      projectId: recipient.projectId,
    })).resolves.toMatchObject({ ok: false });
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("rejects a stale project before an image or membership read", async () => {
    useScope(recipient);
    await expect(changeGlanceImageSharing(owner, imageId, {
      kind: "grant",
      projectId: recipient.projectId,
    })).resolves.toMatchObject({ ok: false, error: { code: "context-changed" } });
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });
});
