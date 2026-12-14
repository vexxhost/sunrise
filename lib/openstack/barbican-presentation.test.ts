import { describe, expect, it } from "vitest";
import {
  getOrderResultIds,
  orderDisplayName,
  orderStatusDetail,
} from "./barbican-presentation";
import { parseBarbicanOrder } from "./barbican-schema";

const id = "33333333-3333-4333-8333-333333333333";

describe("Barbican order presentation", () => {
  it("keeps valid result IDs when the other result reference is malformed", () => {
    const order = parseBarbicanOrder({
      order_ref: `/v1/orders/${id}`,
      type: "asymmetric",
      secret_ref: "https://barbican.example/v1/secrets/not-a-uuid",
      container_ref: `https://barbican.example/v1/containers/${id}`,
    });
    expect(getOrderResultIds(order)).toEqual({
      secretId: null,
      containerId: id,
    });
  });

  it("preserves failure details and labels an unnamed order by type", () => {
    const order = parseBarbicanOrder({
      order_ref: `/v1/orders/${id}`,
      type: "key",
      status: "ERROR",
      sub_status: "generation_failed",
      meta: { name: " " },
    });
    expect(getOrderResultIds(order)).toEqual({
      secretId: null,
      containerId: null,
    });
    expect(orderDisplayName(order)).toBe("key order");
    expect(orderStatusDetail(order)).toBe("generation_failed");
    expect(
      orderStatusDetail({
        ...order,
        sub_status_message: "Key generation failed",
      }),
    ).toBe("Key generation failed");
  });
});
