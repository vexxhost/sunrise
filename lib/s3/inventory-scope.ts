export type S3InventoryScope = {
  projectId: string;
  regionId: string;
  roleArn: string;
};

export class S3InventoryScopeError extends Error {}
