import { z } from "zod";

export const NOVA_INSTANCE_IDENTITY_LIMIT = 255;

const printable = z
  .string()
  .trim()
  .max(NOVA_INSTANCE_IDENTITY_LIMIT)
  .regex(
    /^[^\p{C}\p{Zl}\p{Zp}\u{10000}-\u{10ffff}]*$/u,
    "Use printable text on one line.",
  );

export const instanceDisplayName = printable.min(1, "Enter a display name.");
export const instanceDescription = printable
  .nullable()
  .transform((value) => value || null);

export type InstanceIdentity = {
  name: string;
  description: string | null;
};
