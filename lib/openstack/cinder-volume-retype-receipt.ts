import { z } from "zod";

export const CINDER_VOLUME_TYPE_ID_MICROVERSION = "3.63";
export const cinderRetypeTypeId = z.uuid().transform((id) => id.toLowerCase());
export const cinderRetypePublicType = z
  .object({
    id: cinderRetypeTypeId,
    name: z.string().min(1).max(255),
    is_public: z.literal(true),
    extra_specs: z.object({ multiattach: z.string().optional() }),
  })
  .transform(({ id, name, extra_specs }) => ({
    id,
    name,
    multiattach: extra_specs.multiattach === "<is> True",
  }));

export const cinderVolumeRetypeTarget = z.object({
  previousTypeId: cinderRetypeTypeId,
  targetTypeId: cinderRetypeTypeId,
});

export type CinderVolumeRetypeTarget = z.output<
  typeof cinderVolumeRetypeTarget
>;
