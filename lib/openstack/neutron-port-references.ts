import { z } from "zod";

export type NeutronPortReference = { id: string; name: string };
export const MAX_NEUTRON_PORT_REFERENCES = 100;
const uuid = z.uuid().toLowerCase();

export function neutronPortReferenceIds(
  primary: string | null | undefined,
  related: readonly string[],
) {
  const ids = new Set<string>();
  for (const value of [primary, ...related]) {
    const parsed = uuid.safeParse(value);
    if (parsed.success) ids.add(parsed.data);
    if (ids.size === MAX_NEUTRON_PORT_REFERENCES) break;
  }
  return [...ids].sort();
}
