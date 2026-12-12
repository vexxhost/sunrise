"use client";

import { useOperations } from "@/components/operations/OperationsProvider";
import type { MutationResult } from "@/lib/mutations";
import type { RecordsetProvisioningReceipt } from "@/lib/openstack/designate-recordset-receipts";

export function useRecordsetOperation() {
  const { registerOperation } = useOperations();
  return (result: MutationResult<RecordsetProvisioningReceipt | null>) => {
    if (!result.ok || !result.data || !result.scope.regionId) return;
    const { recordsetId, ...receipt } = result.data;
    registerOperation({
      kind: "dns-recordset-change", resourceId: recordsetId, ...receipt,
      scope: { projectId: result.scope.projectId, regionId: result.scope.regionId },
      requestId: result.requestId,
    });
  };
}
