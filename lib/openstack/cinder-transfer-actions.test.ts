import { beforeEach, describe, expect, it, vi } from "vitest";
import { mutationFailure, mutationSuccess } from "@/lib/mutations";
import { OpenStackRequestError } from "./request";

const mock = vi.hoisted(() => ({
  guard: vi.fn(),
  read: vi.fn(),
  mutate: vi.fn(),
  discover: vi.fn(),
}));
vi.mock("@/lib/mutation-context", () => ({ guardMutationContext: mock.guard }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: () => true }));
vi.mock("./request-server", () => ({ openstackRequest: mock.read }));
vi.mock("./mutations", () => ({ executeOpenStackMutation: mock.mutate }));
vi.mock("./capabilities-server", () => ({
  CINDER_BASELINE_MICROVERSION: "3.0",
  discoverBlockStorageCapabilities: mock.discover,
}));

import {
  acceptCinderTransfer,
  cancelCinderTransfer,
  checkCinderTransferOwnership,
  createCinderTransfer,
} from "./cinder-transfer-actions";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const volumeId = "3735a710-d548-4138-8bda-8a0a6037f67d";
const id = "d2818ae0-e19f-49a6-8c8d-9223f458a852";
const create = { volumeId, name: " Data handoff ", includeSnapshots: false };
const cancel = { id, volumeId };
const volume = {
  id: volumeId,
  status: "available",
  attachments: [],
  encrypted: false,
  "os-vol-tenant-attr:tenant_id": scope.projectId,
};
const pendingVolume = { ...volume, status: "awaiting-transfer" };
const transfer = {
  id,
  volume_id: volumeId,
  source_project_id: scope.projectId,
  destination_project_id: null,
  accepted: false,
};
const created = {
  ...transfer,
  auth_key: "00112233aabbccdd",
  no_snapshots: true,
};
const capabilities = {
  discoveryStatus: "available",
  microversions: { minimum: "3.0", maximum: "3.71" },
};

function simulateWrite(payload: unknown, status: number) {
  mock.mutate.mockImplementation(async ({ transform, successMessage }) => {
    try {
      return mutationSuccess({
        scope,
        data: transform(payload, status),
        message: successMessage,
      });
    } catch {
      return mutationFailure(
        {
          code: "invalid-response",
          message: "Unexpected response.",
          retryable: true,
        },
        scope,
      );
    }
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mock.guard.mockResolvedValue({ ok: true, context: { scope } });
  mock.discover.mockResolvedValue(capabilities);
  mock.read.mockResolvedValue({ volume });
  simulateWrite({ transfer: created }, 202);
});

describe("Cinder transfer creation", () => {
  it.each([false, true])(
    "sets snapshot inclusion explicitly (%s) and returns only credentials",
    async (includeSnapshots) => {
      simulateWrite(
        {
          transfer: {
            ...created,
            no_snapshots: !includeSnapshots,
            links: ["ignored"],
            salt: "ignored",
          },
        },
        202,
      );
      await expect(
        createCinderTransfer(scope, { ...create, includeSnapshots }),
      ).resolves.toMatchObject({
        ok: true,
        data: { id, authKey: created.auth_key },
      });
      expect(await mock.mutate.mock.results[0].value).toHaveProperty("data", {
        id,
        authKey: created.auth_key,
      });
      expect(mock.mutate).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          scope,
          method: "POST",
          path: "/volume-transfers",
          apiVersion: "volume 3.59",
          body: {
            transfer: {
              volume_id: volumeId,
              name: "Data handoff",
              no_snapshots: !includeSnapshots,
            },
          },
        }),
      );
    },
  );

  it.each([
    { status: "in-use" },
    { status: "awaiting-transfer" },
    { attachments: [{}] },
    { encrypted: true },
    { "os-vol-tenant-attr:tenant_id": "other-project" },
    { "os-vol-tenant-attr:tenant_id": null },
  ])("rejects unsafe volumes (%j) before writing", async (updates) => {
    mock.read.mockResolvedValueOnce({ volume: { ...volume, ...updates } });
    await expect(createCinderTransfer(scope, create)).resolves.toMatchObject({
      ok: false,
      error: { requestAttempted: false },
    });
    expect(mock.mutate).not.toHaveBeenCalled();
  });

  it("does not write in a stale scope or above the configured ceiling", async () => {
    mock.guard.mockResolvedValueOnce({
      ok: false,
      result: mutationFailure({
        code: "context-changed",
        message: "Scope changed",
        retryable: false,
      }),
    });
    await expect(createCinderTransfer(scope, create)).resolves.toMatchObject({
      ok: false,
      error: { code: "context-changed" },
    });
    mock.discover.mockResolvedValueOnce({
      ...capabilities,
      configuredMicroversionMaximum: "3.58",
    });
    await expect(createCinderTransfer(scope, create)).resolves.toMatchObject({
      ok: false,
      error: { code: "service-unavailable", requestAttempted: false },
    });
    expect(mock.read).not.toHaveBeenCalled();
    expect(mock.mutate).not.toHaveBeenCalled();
  });

  it("uses the negotiated minimum for ownership checks as well as writes", async () => {
    mock.discover.mockResolvedValueOnce({
      ...capabilities,
      microversions: { minimum: "3.60", maximum: "3.71" },
    });
    await expect(createCinderTransfer(scope, create)).resolves.toMatchObject({
      ok: true,
    });
    expect(mock.read).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        path: `/volumes/${volumeId}`,
        apiVersion: "volume 3.60",
      }),
    );
    expect(mock.mutate).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ apiVersion: "volume 3.60" }),
    );
  });

  it.each([
    { volume_id: id },
    { auth_key: undefined },
    { accepted: true },
    { no_snapshots: false },
    { source_project_id: "other-project" },
  ])(
    "withholds credentials for an unconfirmed response (%j)",
    async (changes) => {
      simulateWrite({ transfer: { ...created, ...changes } }, 202);
      const result = await createCinderTransfer(scope, create);
      expect(result).toMatchObject({
        ok: false,
        error: { code: "invalid-response" },
      });
      expect(JSON.stringify(result)).not.toContain(created.auth_key);
      expect(mock.mutate).toHaveBeenCalledTimes(1);
    },
  );

  it("does not expose raw Cinder validation messages", async () => {
    mock.mutate.mockResolvedValueOnce(
      mutationFailure({
        code: "validation-failed",
        message: created.auth_key,
        status: 400,
        retryable: false,
      }),
    );
    const result = await createCinderTransfer(scope, create);
    expect(JSON.stringify(result)).not.toContain(created.auth_key);
  });
});

describe("Cinder transfer cancellation", () => {
  it.each([
    { accepted: true },
    { source_project_id: "other-project" },
    { volume_id: id },
    { destination_project_id: "other-project" },
  ])("does not cancel a stale or unrelated request (%j)", async (changes) => {
    mock.read
      .mockResolvedValueOnce({ volume: pendingVolume })
      .mockResolvedValueOnce({ transfer: { ...transfer, ...changes } });
    await expect(cancelCinderTransfer(scope, cancel)).resolves.toMatchObject({
      ok: false,
      error: { requestAttempted: false },
    });
    expect(mock.mutate).not.toHaveBeenCalled();
  });

  it.each([scope.projectId, "recipient-project"])(
    "requires both a missing transfer and the available volume under the original project (%s)",
    async (owner) => {
      mock.read
        .mockResolvedValueOnce({ volume: pendingVolume })
        .mockResolvedValueOnce({ transfer })
        .mockRejectedValueOnce(new OpenStackRequestError(404, "Not found"))
        .mockResolvedValueOnce({
          volume: { ...volume, "os-vol-tenant-attr:tenant_id": owner },
        });
      simulateWrite(null, 202);
      await expect(cancelCinderTransfer(scope, cancel)).resolves.toMatchObject({
        ok: true,
        data: { confirmed: owner === scope.projectId },
      });
      expect(mock.mutate).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          method: "DELETE",
          path: `/volume-transfers/${id}`,
          apiVersion: "volume 3.59",
        }),
      );
    },
  );
});

describe("Cinder transfer acceptance", () => {
  const credentials = { id, authKey: created.auth_key };
  const accepted = { id, volume_id: volumeId };

  it("submits once in the recipient scope and verifies only the acknowledged volume", async () => {
    simulateWrite(
      {
        transfer: {
          ...accepted,
          auth_key: credentials.authKey,
          links: ["ignored"],
        },
      },
      202,
    );
    const result = await acceptCinderTransfer(scope, credentials);
    expect(result).toMatchObject({
      ok: true,
      data: { volumeId, confirmed: true },
    });
    expect(JSON.stringify(result)).not.toContain(credentials.authKey);
    expect(mock.mutate).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        scope,
        method: "POST",
        path: `/volume-transfers/${id}/accept`,
        apiVersion: "volume 3.59",
        rawBody: {
          contentType: "application/json",
          text: JSON.stringify({ accept: { auth_key: credentials.authKey } }),
        },
      }),
    );
    expect(mock.read).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        path: `/volumes/${volumeId}`,
        regionId: scope.regionId,
        apiVersion: "volume 3.59",
      }),
    );
    expect(mock.mutate.mock.invocationCallOrder[0]).toBeLessThan(
      mock.read.mock.invocationCallOrder[0],
    );
  });

  it.each([
    { id: volumeId },
    { accepted: false },
    { destination_project_id: "other-project" },
  ])(
    "treats a contradictory acknowledgement as unconfirmed (%j)",
    async (changes) => {
      simulateWrite({ transfer: { ...accepted, ...changes } }, 202);
      await expect(
        acceptCinderTransfer(scope, credentials),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "invalid-response" },
      });
      expect(mock.mutate).toHaveBeenCalledTimes(1);
      expect(mock.read).not.toHaveBeenCalled();
    },
  );

  it.each([
    { "os-vol-tenant-attr:tenant_id": "donor-project" },
    { "os-vol-tenant-attr:tenant_id": undefined },
    { status: "awaiting-transfer" },
    { id },
  ])("does not confirm visibility as ownership (%j)", async (changes) => {
    simulateWrite({ transfer: accepted }, 202);
    mock.read.mockResolvedValueOnce({ volume: { ...volume, ...changes } });
    await expect(
      acceptCinderTransfer(scope, credentials),
    ).resolves.toMatchObject({
      ok: true,
      data: { volumeId, confirmed: false },
    });
    await expect(
      checkCinderTransferOwnership(scope, volumeId),
    ).resolves.toMatchObject({ ok: true, data: { confirmed: true } });
    expect(mock.mutate).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed credentials or a changed project without submitting", async () => {
    await expect(
      acceptCinderTransfer(scope, {
        ...credentials,
        authKey: "https://invalid.example/",
      }),
    ).resolves.toMatchObject({ ok: false, error: { requestAttempted: false } });
    mock.guard.mockResolvedValueOnce({
      ok: false,
      result: mutationFailure({
        code: "context-changed",
        message: "Scope changed",
        retryable: false,
      }),
    });
    await expect(
      acceptCinderTransfer(scope, credentials),
    ).resolves.toMatchObject({ ok: false, error: { code: "context-changed" } });
    expect(mock.mutate).not.toHaveBeenCalled();
  });

  it.each([400, 403, 413, 503])(
    "never returns raw rejection text for %s",
    async (status) => {
      mock.mutate.mockResolvedValueOnce(
        mutationFailure({
          code: "service-error",
          status,
          message: credentials.authKey,
          retryable: status >= 500,
        }),
      );
      const result = await acceptCinderTransfer(scope, credentials);
      expect(result).toMatchObject({ ok: false, error: { status } });
      expect(JSON.stringify(result)).not.toContain(credentials.authKey);
      expect(mock.read).not.toHaveBeenCalled();
    },
  );
});
