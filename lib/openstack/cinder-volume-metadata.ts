import { z } from "zod";

export const MAX_VOLUME_METADATA_ENTRIES = 64;
export const MAX_VOLUME_METADATA_LENGTH = 255;
export const CINDER_VOLUME_METADATA_ETAG_MICROVERSION = "3.15";

export const volumeMetadataSchema = z
  .array(
    z.object({
      key: z
        .string()
        .trim()
        .min(1, "Enter a metadata key.")
        .max(
          MAX_VOLUME_METADATA_LENGTH,
          "Use at most 255 characters for a metadata key.",
        )
        .regex(
          /^[A-Za-z0-9_:. /-]+$/,
          "Use letters, numbers, spaces, or _ : . / - in metadata keys.",
        ),
      value: z
        .string()
        .max(
          MAX_VOLUME_METADATA_LENGTH,
          "Use at most 255 characters for a metadata value.",
        ),
    }),
  )
  .max(MAX_VOLUME_METADATA_ENTRIES, "Use no more than 64 metadata entries.")
  .superRefine((entries, ctx) => {
    const seen = new Set<string>();
    for (const [index, { key }] of entries.entries()) {
      if (seen.has(key)) {
        ctx.addIssue({
          code: "custom",
          message: "Metadata keys must be unique.",
          path: [index, "key"],
        });
      }
      seen.add(key);
    }
  });

export type VolumeMetadataEntry = z.input<typeof volumeMetadataSchema>[number];
