import { barbicanIdFromRef } from "@/lib/openstack/barbican-schema";
import type { BarbicanContainer, BarbicanOrder } from "@/types/openstack";

export function containerDisplayName(container: BarbicanContainer) {
  return container.name || "Unnamed container";
}

export function orderDisplayName(order: BarbicanOrder) {
  return typeof order.meta.name === "string" && order.meta.name.trim()
    ? order.meta.name
    : `${order.type} order`;
}

export function orderStatusDetail(order: BarbicanOrder) {
  return order.sub_status_message || order.sub_status;
}

function optionalResultId(ref: string | null, kind: "secret" | "container") {
  if (!ref) return null;
  try {
    return barbicanIdFromRef(ref, kind);
  } catch {
    return null;
  }
}

export function getOrderResultIds(order: BarbicanOrder) {
  return {
    secretId: optionalResultId(order.secret_ref, "secret"),
    containerId: optionalResultId(order.container_ref, "container"),
  };
}
