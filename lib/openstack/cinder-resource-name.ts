import { z } from "zod";

export const MAX_CINDER_RESOURCE_NAME = 255;
export const cinderResourceNameFilter = z.string()
  .max(MAX_CINDER_RESOURCE_NAME)
  .transform((value) => value.trim() || null)
  .nullable();

// Permit case and accent equivalents from Cinder's database collation.
const nameCollator = new Intl.Collator("en", { usage: "search", sensitivity: "base" });

export function matchesCinderResourceName(name: string | null | undefined, filter: string) {
  return nameCollator.compare(name?.trim() ?? "", filter) === 0;
}
