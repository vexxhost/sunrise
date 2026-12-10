import { z } from "zod";

export const addressScopeIdSchema = z.uuid().toLowerCase();
const ipVersion = z.union([z.literal(4), z.literal(6)]);
const name = z.string().trim().min(1, "Enter an address scope name.").max(255);

export const addressScopeSchema = z.object({
  id: addressScopeIdSchema,
  name: z.string().nullish().transform((value) => value ?? ""),
  project_id: z.string().nullish(),
  tenant_id: z.string().nullish(),
  ip_version: ipVersion,
  shared: z.boolean().optional(),
});

export const addressScopeCreateSchema = z.strictObject({ name, ipVersion });
export const addressScopeRenameSchema = z.strictObject({ name });
export type AddressScopeChoice = z.output<typeof addressScopeSchema>;
export type CreateAddressScopeInput = z.input<typeof addressScopeCreateSchema>;
