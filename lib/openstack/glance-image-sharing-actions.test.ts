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
  listGlanceIncomingSharesPage,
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

  it("lists only verified grants to the active project from Glance's shared catalog", async () => {
    useScope(recipient);
    const privateId = "e3dbac25-f2d4-40f3-aaee-f648dbfe7d2d";
    const ownedId = "e3dbac25-f2d4-40f3-aaee-f648dbfe7d2e";
    const deletedId = "e3dbac25-f2d4-40f3-aaee-f648dbfe7d2f";
    mocks.openstackRequest.mockResolvedValueOnce({
      images: [
        { ...image, name: "Granted image", internal_property: "not returned" },
        { ...image, id: privateId, visibility: "private" },
        { ...image, id: ownedId, owner: recipient.projectId },
        { ...image, id: deletedId, status: "pending_delete" },
        { ...image, id: otherImageId },
      ],
      next: `/v2/images?marker=${otherImageId}`,
    });
    mocks.openstackRequest
      .mockResolvedValueOnce(member)
      .mockRejectedValueOnce(new OpenStackRequestError(404, "Not Found"));

    await expect(listGlanceIncomingSharesPage(recipient, null)).resolves.toEqual({
      shares: [{
        id: imageId,
        name: "Granted image",
        ownerProjectId: owner.projectId,
        status: "pending",
      }],
      nextMarker: otherImageId,
    });
    expect(mocks.openstackRequest.mock.calls.map(([request]) => request.path)).toEqual([
      "/v2/images?visibility=shared&member_status=all&limit=25&sort=created_at%3Adesc%2Cid%3Adesc",
      `${imagePath}/members/${recipient.projectId}`,
      `/v2/images/${otherImageId}/members/${recipient.projectId}`,
    ]);
  });

  it("preserves continuation when a candidate page has no incoming grants", async () => {
    useScope(unrelated);
    mocks.openstackRequest
      .mockResolvedValueOnce({ images: [image], next: `/v2/images?marker=${imageId}` })
      .mockRejectedValueOnce(new OpenStackRequestError(404, "Not Found"));
    await expect(listGlanceIncomingSharesPage(unrelated, otherImageId)).resolves.toEqual({
      shares: [],
      nextMarker: imageId,
    });
    expect(mocks.openstackRequest.mock.calls[0][0].path).toContain(`&marker=${otherImageId}`);
  });

  it.each(["accepted", "rejected"] as const)("shows verified %s memberships", async (status) => {
    useScope(recipient);
    mocks.openstackRequest
      .mockResolvedValueOnce({ images: [image] })
      .mockResolvedValueOnce({ ...member, status });
    await expect(listGlanceIncomingSharesPage(recipient, null)).resolves.toMatchObject({
      shares: [{ status }],
      nextMarker: null,
    });
  });

  it("never looks up memberships with a stale project scope or an invalid marker", async () => {
    await expect(listGlanceIncomingSharesPage(recipient, null)).rejects.toThrow("active project and region");
    await expect(listGlanceIncomingSharesPage(owner, "wrong-marker")).rejects.toThrow();
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
  });

  it("rejects a repeated continuation before looking up candidates", async () => {
    useScope(recipient);
    mocks.openstackRequest.mockResolvedValueOnce({
      images: [image],
      next: `/v2/images?marker=${imageId}`,
    });
    await expect(listGlanceIncomingSharesPage(recipient, imageId)).rejects.toThrow("Repeated Glance");
    expect(mocks.openstackRequest).toHaveBeenCalledOnce();
  });

  it.each([
    { ...member, member_id: unrelated.projectId },
    { ...member, image_id: otherImageId },
  ])("rejects a mismatched membership payload", async (payload) => {
    useScope(recipient);
    mocks.openstackRequest.mockResolvedValueOnce({ images: [image] }).mockResolvedValueOnce(payload);
    await expect(listGlanceIncomingSharesPage(recipient, null)).rejects.toThrow("Invalid Glance image membership");
  });

  it("does not report an empty list when membership reads fail", async () => {
    useScope(recipient);
    const error = new OpenStackRequestError(503, "Service Unavailable");
    mocks.openstackRequest.mockResolvedValueOnce({ images: [image] }).mockRejectedValueOnce(error);
    await expect(listGlanceIncomingSharesPage(recipient, null)).rejects.toBe(error);
  });

  it("bounds and deduplicates per-page membership lookups", async () => {
    useScope(recipient);
    const images = Array.from({ length: 24 }, (_, i) => ({
      ...image,
      id: `e3dbac25-f2d4-40f3-aaee-f648dbfe${String(i).padStart(4, "0")}`,
    }));
    let active = 0;
    let peak = 0;
    mocks.openstackRequest.mockResolvedValueOnce({ images: [...images, images[0]] });
    mocks.openstackRequest.mockImplementation(async ({ path }) => {
      active++;
      peak = Math.max(peak, active);
      await Promise.resolve();
      active--;
      return { ...member, image_id: path.split("/")[3] };
    });
    await expect(listGlanceIncomingSharesPage(recipient, null)).resolves.toMatchObject({
      shares: images.map(({ id }) => ({ id, status: "pending" })),
    });
    expect(peak).toBe(5);
    expect(mocks.openstackRequest).toHaveBeenCalledTimes(25);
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
