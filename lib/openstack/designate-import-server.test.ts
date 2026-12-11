import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_ZONE_IMPORT_BYTES,
  zoneImportInputError,
  zoneImportSizeError,
} from "@/lib/openstack/designate-import-input";
import {
  mutationFailure,
  mutationSuccess,
  type MutationErrorCode,
} from "@/lib/mutations";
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
  getDesignateZoneImportStatus,
  importDesignateZone,
  listDesignateZoneImports,
  removeDesignateZoneImport,
} from "./designate-import-server";

const scope = { projectId: "test-project", regionId: "RegionOne" };
const endpoint = "https://designate.example.test/prefix/v2/";
const importId = "8ec17fe1-d1f9-41b4-aa98-4eeb4c27b720";
const secondId = "2150b1bf-dee2-4221-9d85-11f7886fb15f";
const zoneId = "a86dba58-0043-4cc6-a1bb-69d5e86f3ca3";
const file = '$ORIGIN example.test.\n  IN TXT "keep spaces; preserve quotes"\n';
const task = {
  id: importId,
  project_id: scope.projectId,
  status: "COMPLETE",
  zone_id: zoneId,
  created_at: "2026-12-01T10:00:00Z",
  message: "example.test. imported",
};

describe("Designate zone-file import", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.session.mockResolvedValue({
      ...scope,
      keystoneProjectToken: "project-token",
    });
    mocks.policy.mockReturnValue(defaultServicePolicy);
    mocks.endpoint.mockResolvedValue(endpoint);
    mocks.write.mockResolvedValue(
      mutationSuccess({ scope, data: task, message: "Zone import requested." }),
    );
  });

  it("passes raw DNS text without changing whitespace and strips an initial UTF-8 BOM", async () => {
    await expect(
      importDesignateZone(scope, "\uFEFF" + file),
    ).resolves.toMatchObject({
      ok: true,
      data: { id: importId },
    });
    expect(mocks.write).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: "POST",
        endpointOverride: endpoint,
        path: "/zones/tasks/imports",
        rawBody: { contentType: "text/dns", text: file },
        scope,
      }),
    );
    const [{ transform }] = mocks.write.mock.calls[0];
    expect(transform({ ...task, status: "PENDING" })).toMatchObject({
      id: importId,
      status: "PENDING",
      zone_id: null,
    });
    expect(() => transform({ ...task, project_id: "other-project" })).toThrow(
      "Designate returned an unrelated import",
    );
  });

  it.each([
    [" ", "Enter a DNS zone file."],
    [42, "Enter a DNS zone file."],
    ["\0", "Use a UTF-8 text zone file."],
    ["\t$include extra.zone\n", "Use a self-contained zone file"],
    ["$GENERATE 1-10 host$ A 192.0.2.$", "Use a self-contained zone file"],
    ["\u00e9".repeat(MAX_ZONE_IMPORT_BYTES / 2 + 1), zoneImportSizeError],
  ])(
    "rejects invalid input %# before discovery or submission",
    async (input, message) => {
      await expect(importDesignateZone(scope, input)).resolves.toMatchObject({
        ok: false,
        submissionUnknown: false,
        error: {
          code: "validation-failed",
          message: expect.stringContaining(message),
        },
      });
      expect(mocks.endpoint).not.toHaveBeenCalled();
      expect(mocks.write).not.toHaveBeenCalled();
    },
  );

  it("does not mistake directive names in comments or TXT data for directives", () => {
    expect(
      zoneImportInputError('; $INCLUDE more.zone\n@ TXT "$GENERATE"'),
    ).toBeUndefined();
  });

  it("blocks writes after the project changes or when the service is disabled", async () => {
    await expect(
      importDesignateZone({ ...scope, projectId: "stale-project" }, file),
    ).resolves.toMatchObject({ ok: false, error: { code: "context-changed" } });
    mocks.policy.mockReturnValue({
      ...defaultServicePolicy,
      disabledServices: ["dns"],
    });
    await expect(importDesignateZone(scope, file)).resolves.toMatchObject({
      ok: false,
      error: { code: "not-found" },
    });
    expect(mocks.write).not.toHaveBeenCalled();
    expect(mocks.endpoint).not.toHaveBeenCalled();
  });

  it("preserves the retryable discovery error when no POST was sent", async () => {
    mocks.endpoint.mockResolvedValueOnce(null);
    await expect(importDesignateZone(scope, file)).resolves.toMatchObject({
      ok: false,
      submissionUnknown: false,
      error: {
        status: 503,
        message:
          "The cloud service could not complete this action. Try again shortly.",
        retryable: true,
      },
    });
    expect(mocks.write).not.toHaveBeenCalled();
    await expect(importDesignateZone(scope, file)).resolves.toMatchObject({
      ok: true,
    });
    expect(mocks.write).toHaveBeenCalledOnce();
  });

  it.each([
    ["service-error", 503, true],
    ["network-error", undefined, true],
    ["invalid-response", undefined, true],
    ["validation-failed", 400, false],
    ["permission-denied", 403, false],
  ] satisfies [MutationErrorCode, number | undefined, boolean][])(
    "reports uncertainty for ambiguous submission failures: %s (%s)",
    async (code, status, submissionUnknown) => {
      const failure = mutationFailure(
        { code, status, message: "Request failed.", retryable: true },
        scope,
      );
      mocks.write.mockResolvedValueOnce(failure);
      await expect(importDesignateZone(scope, file)).resolves.toEqual({
        ...failure,
        submissionUnknown,
      });
      expect(mocks.write).toHaveBeenCalledOnce();
    },
  );

  it("pages project-owned task history, retaining a failed task without a zone link", async () => {
    const failed = {
      ...task,
      id: secondId,
      status: "ERROR",
      message: "Malformed zonefile.",
      created_at: "2026-12-01T12:00:00Z",
    };
    mocks.read
      .mockResolvedValueOnce({
        imports: [task],
        links: {
          next:
            "https://ignored.test/v2/zones/tasks/imports?marker=" + importId,
        },
      })
      .mockResolvedValueOnce({
        imports: [
          failed,
          { ...task, id: zoneId, project_id: "foreign-project" },
        ],
      });
    await expect(listDesignateZoneImports(scope)).resolves.toEqual([
      {
        id: secondId,
        status: "ERROR",
        message: "Malformed zonefile.",
        created_at: failed.created_at,
        zone_id: null,
      },
      {
        id: importId,
        status: "COMPLETE",
        message: task.message,
        created_at: task.created_at,
        zone_id: zoneId,
      },
    ]);
    expect(mocks.read).toHaveBeenLastCalledWith(
      expect.objectContaining({
        endpointOverride: endpoint,
        path: "/zones/tasks/imports?limit=100&marker=" + importId,
      }),
    );
  });

  it.each([
    ["PENDING", null, "pending"],
    ["COMPLETE", zoneId, "succeeded"],
    ["COMPLETE", null, "unverified"],
    ["ERROR", null, "failed"],
    ["UNKNOWN", null, "unverified"],
  ] as const)("reads an exact %s task without forwarding its message", async (status, zone_id, outcome) => {
    mocks.read.mockResolvedValueOnce({ ...task, status, zone_id, message: "Backend detail" });
    await expect(getDesignateZoneImportStatus(scope, importId)).resolves.toMatchObject({
      ok: true,
      data: outcome,
    });
    expect(mocks.read).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ path: `/zones/tasks/imports/${importId}` }),
    );
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it.each([{ ...task, id: secondId }, { ...task, project_id: "another-project" }])(
    "does not observe an unrelated import task",
    async (response) => {
      mocks.read.mockResolvedValueOnce(response);
      await expect(getDesignateZoneImportStatus(scope, importId)).resolves.toMatchObject({
        ok: false,
        error: { code: "not-found", retryable: false },
      });
    },
  );

  it("does not observe an import after the active region changes", async () => {
    await expect(getDesignateZoneImportStatus({ ...scope, regionId: "RegionTwo" }, importId))
      .resolves.toMatchObject({ ok: false, error: { code: "context-changed" } });
    expect(mocks.endpoint).not.toHaveBeenCalled();
    expect(mocks.read).not.toHaveBeenCalled();
  });

  describe("removing import history entries", () => {
    it.each(["COMPLETE", "ERROR"])(
      "removes a %s task without changing the imported zone",
      async (status) => {
        mocks.read.mockResolvedValueOnce({ ...task, status });
        mocks.write.mockResolvedValueOnce(
          mutationSuccess({
            scope,
            data: null,
            message: "Zone import entry removed.",
          }),
        );
        const path = `/zones/tasks/imports/${importId}`;

        await expect(
          removeDesignateZoneImport(scope, importId.toUpperCase()),
        ).resolves.toMatchObject({ ok: true, data: null });
        expect(mocks.read).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ endpointOverride: endpoint, path }),
        );
        expect(mocks.write).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            scope,
            endpointOverride: endpoint,
            method: "DELETE",
            path,
          }),
        );
        const [write] = mocks.write.mock.calls[0];
        expect(write.body).toBeUndefined();
        expect(write.removedResource).toBeUndefined();
        expect(write.transform(null)).toBeNull();
      },
    );

    it.each(["PENDING", "RUNNING", "UNRECOGNIZED"])(
      "does not remove a %s task",
      async (status) => {
        mocks.read.mockResolvedValueOnce({ ...task, status });
        await expect(
          removeDesignateZoneImport(scope, importId),
        ).resolves.toMatchObject({
          ok: false,
          error: { code: "conflict" },
        });
        expect(mocks.write).not.toHaveBeenCalled();
      },
    );

    it.each([
      { ...task, project_id: "foreign-project" },
      { ...task, id: secondId },
    ])("rejects an unrelated task response", async (response) => {
      mocks.read.mockResolvedValueOnce(response);
      await expect(
        removeDesignateZoneImport(scope, importId),
      ).resolves.toMatchObject({ ok: false, error: { status: 404 } });
      expect(mocks.write).not.toHaveBeenCalled();
    });

    it("does not contact Designate for an invalid ID or stale project or region", async () => {
      await expect(
        removeDesignateZoneImport(scope, "not-an-import"),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: "validation-failed" },
      });
      for (const stale of [
        { ...scope, projectId: "previous-project" },
        { ...scope, regionId: "RegionTwo" },
      ]) {
        await expect(
          removeDesignateZoneImport(stale, importId),
        ).resolves.toMatchObject({
          ok: false,
          error: { code: "context-changed" },
        });
      }
      expect(mocks.endpoint).not.toHaveBeenCalled();
      expect(mocks.read).not.toHaveBeenCalled();
      expect(mocks.write).not.toHaveBeenCalled();
    });
  });
});
