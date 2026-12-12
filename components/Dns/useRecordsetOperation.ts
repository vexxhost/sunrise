"use client";

import { useOperations } from "@/components/operations/OperationsProvider";
import type { MutationResult } from "@/lib/mutations";
import type { RecordsetMutationReceipt } from "@/lib/openstack/designate-recordset-receipts";

export function useRecordsetOperation() {
  const { registerOperation } = useOperations();
  return (result: MutationResult<RecordsetMutationReceipt | null>) => {
    if (!result.ok || !result.data || !result.scope.regionId) return;
    const { recordsetId, ...receipt } = result.data;
    const target = {
      resourceId: recordsetId,
      scope: { projectId: result.scope.projectId, regionId: result.scope.regionId },
      requestId: result.requestId,
    };
    if (receipt.operation === "delete") {
      registerOperation({
        ...target, kind: "dns-recordset-delete", name: receipt.name, zoneId: receipt.zoneId, zoneAccess: receipt.zoneAccess,
      });
    } else {
      registerOperation({ ...target, kind: "dns-recordset-change", ...receipt });
    }
  };
}
