import { z } from "zod";
import { normalizeMutationProjectId } from "@/lib/mutations";

export const interfaceFixedIpSchema = z
  .string()
  .trim()
  .pipe(z.union([z.ipv4(), z.ipv6()], "Enter a valid IPv4 or IPv6 address."));

export const interfaceNetworkSchema = z.object({
  id: z.uuid().toLowerCase(),
  shared: z.boolean(),
  project_id: z.string().optional(),
  tenant_id: z.string().optional(),
  admin_state_up: z.boolean(),
});

export function isInstanceAttachmentNetwork(
  network: Omit<z.output<typeof interfaceNetworkSchema>, "id">,
  projectId: string,
) {
  const owner = normalizeMutationProjectId(
    network.project_id ?? network.tenant_id,
  );
  return (
    network.admin_state_up &&
    (network.shared ||
      (Boolean(owner) && owner === normalizeMutationProjectId(projectId)))
  );
}
