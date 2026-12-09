import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultServicePolicy } from "@/lib/service-policy";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getServicePolicy: vi.fn(),
  openstackRequest: vi.fn(),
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

import { listGlanceImportActivity } from "./glance-import-activity-actions";
import { OpenStackPayloadError, OpenStackRequestError } from "./request";

const scope = {
  projectId: "11111111222243338444555555555555",
  regionId: "RegionOne",
};
const id = "e3dbac25-f2d4-40f3-aaee-f648dbfe7d2c";
const task = {
  id: "09f8cb85-4fc7-4199-ac2f-d5ec3197738a",
  image_id: id,
  owner: scope.projectId,
  type: "api_image_import",
  status: "processing",
  created_at: "2026-12-09T05:59:48.000000",
  request_id: "req-example",
};

describe("Glance import activity", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getSession.mockResolvedValue(scope);
    mocks.getServicePolicy.mockReturnValue(defaultServicePolicy);
  });

  it("only returns allowlisted fields from owned import tasks, newest first", async () => {
    const newest = "14d4f4ce-261a-4b72-be6e-2b9e651602e5";
    mocks.openstackRequest
      .mockResolvedValueOnce({ id, owner: scope.projectId })
      .mockResolvedValueOnce({
        tasks: [
          task,
          {
            ...task,
            id: newest,
            status: "failure",
            updated_at: "2026-12-09T06:10:00Z",
            request_id: "not a valid request id",
            input: { uri: "https://private.example/import" },
            result: { location: "private-backend" },
            message: "Internal exception",
          },
          { ...task, owner: "foreign-project" },
          { ...task, image_id: newest },
          { ...task, type: "other_task" },
        ],
      });

    await expect(listGlanceImportActivity(scope, id)).resolves.toEqual([
      {
        id: newest,
        status: "failure",
        createdAt: task.created_at,
        updatedAt: "2026-12-09T06:10:00Z",
        requestId: null,
      },
      {
        id: task.id,
        status: "processing",
        createdAt: task.created_at,
        updatedAt: null,
        requestId: "req-example",
      },
    ]);
    expect(mocks.openstackRequest.mock.calls.map(([request]) => request.path))
      .toEqual([`/v2/images/${id}`, `/v2/images/${id}/tasks`]);
  });

  it.each([{ owner: "another-project" }, { owner: null }])(
    "does not read tasks for an image with unverified project ownership (%j)",
    async (override) => {
      mocks.openstackRequest.mockResolvedValueOnce({ id, ...override });
      await expect(listGlanceImportActivity(scope, id)).resolves.toBeNull();
      expect(mocks.openstackRequest).toHaveBeenCalledTimes(1);
    },
  );

  it("refuses a stale region before contacting Glance", async () => {
    await expect(
      listGlanceImportActivity({ ...scope, regionId: "RegionTwo" }, id),
    ).rejects.toThrow("active project and region");
    expect(mocks.openstackRequest).not.toHaveBeenCalled();
  });

  it.each([403, 404])("reports an unavailable task API without inventing an empty list (%s)", async (status) => {
    mocks.openstackRequest
      .mockResolvedValueOnce({ id, owner: scope.projectId })
      .mockRejectedValueOnce(new OpenStackRequestError(status, "Unavailable"));
    await expect(listGlanceImportActivity(scope, id)).resolves.toBeNull();
  });

  it("distinguishes a genuine empty list from a malformed service response", async () => {
    mocks.openstackRequest
      .mockResolvedValueOnce({ id, owner: scope.projectId })
      .mockResolvedValueOnce({ tasks: [] })
      .mockResolvedValueOnce({ id, owner: scope.projectId })
      .mockResolvedValueOnce({});
    await expect(listGlanceImportActivity(scope, id)).resolves.toEqual([]);
    await expect(listGlanceImportActivity(scope, id)).rejects.toBeInstanceOf(
      OpenStackPayloadError,
    );
  });
});
