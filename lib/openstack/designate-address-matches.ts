import { z } from "zod";
import {
  MAX_RECORDSET_ADDRESS_LENGTH,
  recordsetLookupSchema,
} from "./designate-recordset-input";

export const MAX_DESIGNATE_ADDRESS_MATCHES = 32;

export const designateAddressMatchSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .refine((value) => !value.includes("*")),
    address: z
      .string()
      .trim()
      .max(MAX_RECORDSET_ADDRESS_LENGTH)
      .pipe(z.union([z.ipv4(), z.ipv6()])),
  })
  .transform((input, ctx) => {
    const match = recordsetLookupSchema.safeParse({
      ...input,
      nameMatch: "exact",
      type: input.address.includes(":") ? "AAAA" : "A",
    });
    if (!match.success || !match.data.address) {
      ctx.addIssue({
        code: "custom",
        message: "Enter a full DNS name and IP address.",
      });
      return z.NEVER;
    }
    return { name: match.data.name, address: match.data.address };
  });

export type DesignateAddressMatch = z.output<
  typeof designateAddressMatchSchema
>;

export function designateAddressMatchKey({
  name,
  address,
}: DesignateAddressMatch) {
  return `${name}/${address}`;
}
