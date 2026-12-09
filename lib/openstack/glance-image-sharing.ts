import { z } from "zod";
import type { MemberStatus } from "@/types/openstack";

export const glanceMemberProjectId = z
  .string()
  .trim()
  .regex(/^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i);

export type GlanceImageMember = {
  projectId: string;
  status: MemberStatus;
};

export type GlanceImageSharing =
  | { kind: "owner"; members: GlanceImageMember[] }
  | { kind: "recipient"; member: GlanceImageMember };

export type GlanceImageSharingChange =
  | { kind: "grant" | "revoke"; projectId: string }
  | { kind: "respond"; status: "accepted" | "rejected" };

export type GlanceIncomingShare = {
  id: string;
  name: string | null;
  ownerProjectId: string;
  status: MemberStatus;
};

export type GlanceIncomingSharesPage = {
  shares: GlanceIncomingShare[];
  nextMarker: string | null;
};

export function glanceIncomingSharesKey(regionId: string, projectId: string) {
  return [regionId, projectId, "glance-incoming-shares"] as const;
}
