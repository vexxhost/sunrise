import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultServicePolicy } from "@/lib/service-policy";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  endpoint: vi.fn(),
  policy: vi.fn(),
  read: vi.fn(),
  write: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/session", async (original) => ({
  ...(await original<typeof import("@/lib/session")>()),
  getSession: mocks.session,
}));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: mocks.policy }));
vi.mock("@/lib/openstack/catalog", () => ({
  getServiceEndpoint: mocks.endpoint,
}));
vi.mock("@/lib/openstack/request-server", () => ({
  openstackRequest: mocks.read,
}));
vi.mock("@/lib/openstack/mutations", () => ({
  executeOpenStackMutation: mocks.write,
}));

import {
  getDesignateZoneTransferKey,
  listDesignateZoneTransfers,
  mutateDesignateZoneTransfer,
} from "./designate-transfer-server";

const owner = {
  projectId: "16ade46c85a1435bb86d9138d37da57e",
  regionId: "RegionOne",
};
const recipient = { ...owner, projectId: "232e37df46af42089710e2ae39111c2f" };
const unrelated = { ...owner, projectId: "39340c11b77c41c0a3f971aace48f027" };
const zone = {
  id: "a86dba58-0043-4cc6-a1bb-69d5e86f3ca3",
  name: "example.test.",
  project_id: owner.projectId,
  type: "PRIMARY",
  status: "ACTIVE",
  action: "NONE",
};
const offer = {
  id: "8ec17fe1-d1f9-41b4-aa98-4eeb4c27b720",
  zone_id: zone.id,
  zone_name: zone.name,
  project_id: owner.projectId,
  status: "ACTIVE",
  target_project_id: recipient.projectId,
  key: "FakeKey1",
};
const offerInput = {
  operation: "offer",
  zoneId: zone.id,
  targetProjectId: recipient.projectId,
};
const acceptInput = {
  operation: "accept",
  requestId: offer.id,
  key: offer.key,
};
const cancelInput = { operation: "cancel", requestId: offer.id };
const taskPath = "/zones/tasks/transfer_requests";
const offerPath = `${taskPath}/${offer.id}`;

function useScope(scope: typeof owner) {
  mocks.session.mockResolvedValue({
    ...scope,
    keystoneProjectToken: "scoped-token",
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  useScope(owner);
  mocks.policy.mockReturnValue(defaultServicePolicy);
  mocks.endpoint.mockResolvedValue("https://designate.example.test/prefix/v2/");
  mocks.write.mockResolvedValue({ ok: true, data: null });
});

describe("Designate ownership transfer visibility", () => {
  it("lists only targeted, active incoming and outgoing offers and never serializes a key", async () => {
    const incoming = {
      ...offer,
      id: zone.id,
      project_id: unrelated.projectId,
      target_project_id: owner.projectId,
    };
    mocks.read.mockResolvedValue({
      transfer_requests: [
        offer,
        incoming,
        { ...offer, project_id: unrelated.projectId },
        { ...offer, target_project_id: null },
        { ...offer, status: "COMPLETE" },
      ],
    });
    await expect(listDesignateZoneTransfers(owner)).resolves.toEqual([
      {
        id: offer.id,
        zone_id: zone.id,
        zone_name: zone.name,
        project_id: owner.projectId,
        target_project_id: recipient.projectId,
        status: "ACTIVE",
      },
      {
        id: incoming.id,
        zone_id: zone.id,
        zone_name: zone.name,
        project_id: unrelated.projectId,
        target_project_id: owner.projectId,
        status: "ACTIVE",
      },
    ]);
    expect(mocks.read).toHaveBeenCalledWith(
      expect.objectContaining({ path: `${taskPath}?limit=100` }),
    );
  });

  it.each([recipient, unrelated])(
    "never reveals a key to another project, even if Designate returns it",
    async (scope) => {
      useScope(scope);
      mocks.read.mockResolvedValue(offer);
      await expect(
        getDesignateZoneTransferKey(scope, offer.id),
      ).rejects.toMatchObject({ status: 404 });
      expect(mocks.read).toHaveBeenCalledTimes(1);
    },
  );

  it("reveals the key only after rechecking zone ownership", async () => {
    mocks.read
      .mockResolvedValueOnce(offer)
      .mockResolvedValueOnce({ ...zone, project_id: recipient.projectId });
    await expect(
      getDesignateZoneTransferKey(owner, offer.id),
    ).rejects.toMatchObject({ status: 404 });
    mocks.read.mockResolvedValueOnce(offer).mockResolvedValueOnce(zone);
    await expect(getDesignateZoneTransferKey(owner, offer.id)).resolves.toBe(
      offer.key,
    );
  });
});

describe("Designate ownership transfer mutations", () => {
  it("offers an owned zone to an explicit project without returning the key", async () => {
    mocks.read.mockResolvedValueOnce(zone);
    mocks.write.mockImplementation(async ({ transform }) => ({
      ok: true,
      data: transform(offer),
    }));
    await expect(
      mutateDesignateZoneTransfer(owner, offerInput),
    ).resolves.toMatchObject({ ok: true, data: null });
    expect(mocks.write).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "POST",
        path: `/zones/${zone.id}/tasks/transfer_requests`,
        body: { target_project_id: recipient.projectId },
        scope: owner,
      }),
    );
  });

  it("rejects a stale scope, a self-transfer, and a zone owned by another project", async () => {
    await expect(
      mutateDesignateZoneTransfer(recipient, offerInput),
    ).resolves.toMatchObject({ ok: false });
    await expect(
      mutateDesignateZoneTransfer(owner, {
        ...offerInput,
        targetProjectId: owner.projectId,
      }),
    ).resolves.toMatchObject({ ok: false });
    mocks.read.mockResolvedValueOnce({
      ...zone,
      project_id: recipient.projectId,
    });
    await expect(
      mutateDesignateZoneTransfer(owner, offerInput),
    ).resolves.toMatchObject({ ok: false });
    expect(mocks.read).toHaveBeenCalledTimes(1);
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it.each([
    [unrelated, acceptInput],
    [owner, acceptInput],
    [recipient, cancelInput],
  ])(
    "rejects a scoped admin acting on the wrong side of an offer",
    async (scope, input) => {
      useScope(scope);
      mocks.read.mockResolvedValueOnce(offer);
      await expect(
        mutateDesignateZoneTransfer(scope, input),
      ).resolves.toMatchObject({ ok: false, error: { code: "not-found" } });
      expect(mocks.write).not.toHaveBeenCalled();
    },
  );

  it.each([null, unrelated.projectId])(
    "does not accept an offer scoped to %s",
    async (target) => {
      useScope(recipient);
      mocks.read.mockResolvedValueOnce({ ...offer, target_project_id: target });
      await expect(
        mutateDesignateZoneTransfer(recipient, acceptInput),
      ).resolves.toMatchObject({ ok: false });
      expect(mocks.write).not.toHaveBeenCalled();
    },
  );

  it("accepts only as the target and uses the supplied key, not the upstream key", async () => {
    useScope(recipient);
    mocks.read.mockResolvedValueOnce(offer);
    mocks.write.mockImplementation(async ({ transform }) => ({
      ok: true,
      data: transform({
        zone_id: zone.id,
        zone_transfer_request_id: offer.id,
        project_id: recipient.projectId,
        key: offer.key,
      }),
    }));
    await expect(
      mutateDesignateZoneTransfer(recipient, {
        ...acceptInput,
        key: " InputKey2 ",
      }),
    ).resolves.toMatchObject({ ok: true, data: { zoneId: zone.id } });
    expect(mocks.write).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        path: "/zones/tasks/transfer_accepts",
        method: "POST",
        body: { zone_transfer_request_id: offer.id, key: "InputKey2" },
        scope: recipient,
      }),
    );
  });

  it("does not echo backend validation errors that may include a key", async () => {
    useScope(recipient);
    mocks.read.mockResolvedValueOnce(offer);
    mocks.write.mockResolvedValueOnce({
      ok: false,
      error: { status: 400, code: "validation-failed", message: offer.key },
    });
    const result = await mutateDesignateZoneTransfer(recipient, acceptInput);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(offer.key);
  });

  it("cancels a still-active offer only after verifying the current zone owner", async () => {
    mocks.read.mockResolvedValueOnce(offer).mockResolvedValueOnce(zone);
    await expect(
      mutateDesignateZoneTransfer(owner, cancelInput),
    ).resolves.toMatchObject({ ok: true });
    expect(mocks.write).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "DELETE",
        path: offerPath,
        scope: owner,
      }),
    );
  });
});
