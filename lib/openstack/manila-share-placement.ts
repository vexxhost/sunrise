import type { ManilaShareNetwork, ManilaShareType } from "@/types/openstack";

export function resolveManilaSharePlacement(
  types: ManilaShareType[],
  shareTypeId: string | undefined,
  shareNetwork: ManilaShareNetwork | undefined,
) {
  const shareType = types.find((type) =>
    shareTypeId ? type.id === shareTypeId : type.is_default === true,
  );
  const key = "driver_handles_share_servers";
  const flag = String(
    shareType?.required_extra_specs?.[key] ?? shareType?.extra_specs?.[key] ?? "",
  )
    .trim()
    .toLowerCase();
  const networkMode = /^(1|t|true|on|y|yes)$/.test(flag)
    ? "required"
    : /^(0|f|false|off|n|no)$/.test(flag)
      ? "not-used"
      : "unknown";
  const network = networkMode === "required" ? shareNetwork : undefined;
  const issue = !shareType
    ? shareTypeId
      ? "Select an available share type."
      : "No default share type is visible. Select a share type."
    : networkMode === "unknown"
      ? "Could not verify the share network requirement for this share type."
      : networkMode === "required" && !network
        ? "Select a share network for this share type."
        : undefined;

  return { shareType, networkMode, network, issue };
}
