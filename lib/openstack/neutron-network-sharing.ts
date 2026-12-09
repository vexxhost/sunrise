import { z } from "zod";

export const networkShareProjectId = z.string().trim().regex(
  /^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i,
);

export type NetworkSharingScope = { projectId: string; regionId: string };
export const networkProjectAccess = z.enum(["shared", "gateway"]);
export type NetworkProjectAccess = z.infer<typeof networkProjectAccess>;

export type NetworkProjectShare = {
  id: string;
  targetProjectId: string;
};

export type NetworkProjectShares = {
  shares: NetworkProjectShare[];
  sharedWithAll: boolean;
};

export type NetworkProjectShareChange =
  | { kind: "grant"; targetProjectId: string }
  | { kind: "revoke"; targetProjectId: string; policyId: string };
