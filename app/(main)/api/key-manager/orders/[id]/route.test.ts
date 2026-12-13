import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  executeOpenStackMutation: vi.fn(),
  unavailableServiceRouteResponse: vi.fn(),
}));

vi.mock("@/lib/openstack/mutations", () => ({
  executeOpenStackMutation: mocks.executeOpenStackMutation,
}));
vi.mock("@/lib/service-route-guard", () => ({
  unavailableServiceRouteResponse: mocks.unavailableServiceRouteResponse,
}));

import { DELETE } from "./route";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const id = "cf993b5c-3844-4397-bee8-22c89ce6f616";

function request(
  orderId = id,
  origin: string | null = "http://localhost",
  body = { scope } as unknown,
) {
  return DELETE(
    new NextRequest(`http://localhost/api/key-manager/orders/${orderId}`, {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        ...(origin === null ? {} : { Origin: origin }),
      },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: orderId }) },
  );
}

describe("Barbican order deletion route", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.unavailableServiceRouteResponse.mockReturnValue(null);
  });

  it("returns a scoped receipt for only the order ID after HTTP 204", async () => {
    mocks.executeOpenStackMutation.mockImplementation(async ({ transform }) => ({
      ok: true,
      status: "success",
      data: transform({ secret_ref: "unrelated-key-reference" }, 204),
      message: "Order deleted.",
      requestId: "req-barbican",
      scope,
    }));

    const response = await request(id.toUpperCase());

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      data: { orderId: id },
      requestId: "req-barbican",
      scope,
    });
    expect(mocks.executeOpenStackMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "DELETE",
        path: `/v1/orders/${id}`,
        removedResource: { kind: "secret-order", id },
        scope,
      }),
    );
    const [{ transform }] = mocks.executeOpenStackMutation.mock.calls[0];
    expect(transform({ secret_ref: "unrelated-key-reference" }, 204)).toEqual({
      orderId: id,
    });
    expect(() => transform(undefined, 202)).toThrow("did not confirm");
  });

  it.each([null, "https://other.example.test"])(
    "rejects an untrusted request origin %s",
    async (origin) => {
      expect((await request(id, origin)).status).toBe(403);
      expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
    },
  );

  it("rejects malformed order IDs and scope before sending a mutation", async () => {
    expect((await request("not-a-uuid")).status).toBe(400);
    expect((await request(id, undefined, { scope: { projectId: 1 } })).status).toBe(400);
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });

  it("does not delete an order when Key Manager is disabled", async () => {
    mocks.unavailableServiceRouteResponse.mockReturnValue(
      Response.json({ error: "Service disabled" }, { status: 404 }),
    );
    expect((await request()).status).toBe(404);
    expect(mocks.executeOpenStackMutation).not.toHaveBeenCalled();
  });
});
