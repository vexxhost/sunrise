import { z } from "zod";

export const networkShareProjectId = z
  .string()
  .trim()
  .regex(/^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i);

export type NetworkSharingScope = { projectId: string; regionId: string };
export const networkProjectAccess = z.enum(["shared", "gateway"]);
export type NetworkProjectAccess = z.infer<typeof networkProjectAccess>;
export const networkProjectPolicyActions = {
  shared: "access_as_shared",
  gateway: "access_as_external",
} as const;

export type NetworkProjectShare = {
  id: string;
  targetProjectId: string;
};

export type NetworkProjectShares = {
  shares: NetworkProjectShare[];
  sharedWithAll: boolean;
};

export type NetworkGrantChoice = {
  id: string;
  name: string;
  project_id: string;
  "router:external"?: boolean;
};

export type NetworkProjectShareChange =
  | { kind: "grant"; targetProjectId: string }
  | { kind: "revoke"; targetProjectId: string; policyId: string }
  | {
      kind: "retarget";
      targetProjectId: string;
      newTargetProjectId: string;
      policyId: string;
    };
