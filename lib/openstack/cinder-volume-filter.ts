import { z } from "zod";
import { statuses } from "@/types/openstack";
import { cinderResourceNameFilter } from "./cinder-resource-name";

export const cinderVolumeStatuses = Object.keys(statuses);
export const cinderVolumeFilters = z.object({
  status: z.enum(cinderVolumeStatuses).nullable().default(null),
  name: cinderResourceNameFilter.default(null),
});

export type CinderVolumeFilters = z.output<typeof cinderVolumeFilters>;
