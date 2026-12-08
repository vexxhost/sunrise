import { normalizeMutationProjectId } from "@/lib/mutations";

export const novaLaunchNetworkModes = [
  "selected",
  "ports",
  "auto",
  "none",
] as const;
export type NovaLaunchNetworkMode = (typeof novaLaunchNetworkModes)[number];

export const novaLaunchNetworkLabels: Record<NovaLaunchNetworkMode, string> = {
  selected: "Select networks",
  ports: "Existing ports",
  auto: "Automatic",
  none: "No network",
};

export const MAX_NOVA_LAUNCH_NETWORKS = 32;
export const MAX_NOVA_LAUNCH_SECURITY_GROUPS = 32;

export function isAvailableNovaLaunchPort(
  port: {
    project_id?: string;
    tenant_id?: string;
    status: string;
    device_id: string;
    device_owner: string;
  },
  projectId: string,
) {
  const owner = normalizeMutationProjectId(port.project_id ?? port.tenant_id);
  return (
    Boolean(owner) &&
    owner === normalizeMutationProjectId(projectId) &&
    port.status === "DOWN" &&
    port.device_id === "" &&
    port.device_owner === ""
  );
}

// Nova limits the encoded string to 65,535 characters. Base64 uses units of four.
export const MAX_NOVA_USER_DATA_BYTES = Math.floor(65_535 / 4) * 3;
export const novaUserDataSizeError =
  "User data exceeds Nova's limit of 49,149 UTF-8 bytes.";

export function novaUserDataFits(value: string) {
  return (
    value.length <= MAX_NOVA_USER_DATA_BYTES &&
    new TextEncoder().encode(value).byteLength <= MAX_NOVA_USER_DATA_BYTES
  );
}
