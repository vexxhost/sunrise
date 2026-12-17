import { beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  session: vi.fn(),
  request: vi.fn(),
  enabled: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ getSession: mock.session }));
vi.mock("@/lib/service-policy", () => ({ isServiceEnabled: mock.enabled }));
vi.mock("@/lib/deployment-config", () => ({ getServicePolicy: () => ({}) }));
vi.mock("./request-server", () => ({ openstackRequest: mock.request }));

import { redirect } from "next/navigation";
import { readCinderMessage } from "./cinder-message-server";
import { OpenStackRequestError } from "./request";

const id = "c525a952-1291-4906-8c48-6d3d9d3e2f01";
const message = {
  id,
  user_message: "No storage could be allocated.",
  message_level: "ERROR",
  resource_type: "VOLUME",
  resource_uuid: "2de94315-4fb9-4c3b-ba79-a397035fe142",
  request_id: "req-21fda59b-7770-4b9d-9e44-34ddbd2003a3",
  event_id: "fixture-event",
  created_at: "2026-12-17T10:00:00",
  guaranteed_until: "2026-12-24T10:00:00",
};

beforeEach(() => {
  vi.resetAllMocks();
  mock.session.mockResolvedValue({
    regionId: "RegionOne",
    projectId: "active-project",
    keystoneProjectToken: "fixture-project-token",
    keystoneProjectRoles: [{ name: "admin" }],
  });
  mock.enabled.mockReturnValue(true);
});

describe("Cinder project message details", () => {
  it("queries the bounded collection with both filters and returns only user-facing fields", async () => {
    mock.request.mockResolvedValueOnce({
      messages: [
        {
          ...message,
          project_id: "active-project",
          links: [{ href: "https://internal.invalid/volume" }],
          trace: "internal traceback",
        },
      ],
    });
    await expect(readCinderMessage(id.toUpperCase())).resolves.toEqual({
      status: "available",
      message,
    });
    expect(mock.request).toHaveBeenCalledExactlyOnceWith({
      regionId: "RegionOne",
      serviceType: "volumev3",
      serviceName: "cinder",
      apiVersion: "volume 3.5",
      path: `/messages?project_id=active-project&limit=2&id=${id}`,
      errorMode: "throw",
    });
  });

  it.each([undefined, [id, id], "malformed?project_id=other"])(
    "rejects an invalid or repeated ID without a Cinder request",
    async (value) => {
      await expect(readCinderMessage(value)).resolves.toEqual({
        status: "invalid",
      });
      expect(mock.session).not.toHaveBeenCalled();
      expect(mock.request).not.toHaveBeenCalled();
    },
  );

  it("requires a real active project token and honors the regional service policy", async () => {
    mock.session.mockResolvedValueOnce({
      regionId: "RegionOne",
      projectId: "active-project",
      keystone_unscoped_token: "unused",
    });
    await expect(readCinderMessage(id)).resolves.toEqual({
      status: "unavailable",
    });
    mock.enabled.mockReturnValue(false);
    await expect(readCinderMessage(id)).resolves.toEqual({
      status: "unavailable",
    });
    expect(mock.request).not.toHaveBeenCalled();
  });

  it("does not fall back to another project or to a volume lookup when a message is missing", async () => {
    mock.session.mockResolvedValueOnce({
      regionId: "RegionTwo",
      projectId: "another-project",
      keystoneProjectToken: "different-project-token",
    });
    mock.request.mockResolvedValueOnce({ messages: [] });
    await expect(readCinderMessage(id)).resolves.toEqual({ status: "missing" });
    expect(mock.request).toHaveBeenCalledOnce();
    expect(mock.request).toHaveBeenCalledWith(
      expect.objectContaining({
        regionId: "RegionTwo",
        path: `/messages?project_id=another-project&limit=2&id=${id}`,
      }),
    );
  });

  it.each([
    null,
    { messages: [{ ...message, project_id: "foreign-project" }] },
    { messages: [{ ...message, id: "c525a952-1291-4906-8c48-6d3d9d3e2f02" }] },
    { messages: [message, message] },
  ])(
    "rejects an invalid, foreign, or mismatched response instead of showing details",
    async (payload) => {
      mock.request.mockResolvedValueOnce(payload);
      await expect(readCinderMessage(id)).resolves.toEqual({
        status: "unavailable",
      });
    },
  );

  it.each([
    [403, "forbidden"],
    [404, "unavailable"],
    [406, "unavailable"],
    [503, "unavailable"],
  ])(
    "distinguishes Cinder refusal (%i) from a missing message",
    async (code, status) => {
      mock.request.mockRejectedValueOnce(
        new OpenStackRequestError(code, "Synthetic error"),
      );
      await expect(readCinderMessage(id)).resolves.toEqual({ status });
      expect(mock.request).toHaveBeenCalledOnce();
    },
  );

  it("preserves Next.js session refresh redirects", async () => {
    mock.request.mockImplementationOnce(() => redirect("/auth/refresh"));
    await expect(readCinderMessage(id)).rejects.toMatchObject({
      digest: expect.stringContaining("/auth/refresh"),
    });
  });
});
