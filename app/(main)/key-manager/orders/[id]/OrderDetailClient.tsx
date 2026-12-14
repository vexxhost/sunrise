"use client";

import { useRef, useState } from "react";
import { useSuspenseQuery } from "@tanstack/react-query";
import { ScrollText, Trash2 } from "lucide-react";

import { JsonEditor } from "@/components/JsonEditor";
import { DetailField, DetailSection } from "@/components/Instance/DetailFields";
import { BarbicanStatus } from "@/components/KeyManager/BarbicanStatus";
import {
  deleteOrder,
  useRecordOrderRemoval,
} from "@/components/KeyManager/useRecordOrderRemoval";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { RecentResourceTracker } from "@/components/resources/RecentResourceTracker";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { orderQueryOptions } from "@/hooks/queries/useBarbican";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import {
  getOrderResultIds,
  orderDisplayName,
  orderStatusDetail,
} from "@/lib/openstack/barbican-presentation";
import { formatUtcTimestamp } from "@/lib/openstack/time";
import type { MutationScope } from "@/lib/mutations";
import {
  keyManagerListHref,
  resourceDetailHref,
} from "@/lib/resource-detail-paths";

export function OrderDetailClient({
  orderId,
  projectId,
  regionId,
}: {
  orderId: string;
  projectId: string;
  regionId: string;
}) {
  const recordRemoval = useRecordOrderRemoval();
  const query = useSuspenseQuery({
    ...orderQueryOptions(regionId, projectId, orderId),
    refetchInterval: ({ state }) =>
      state.data?.status === "PENDING" ? 5_000 : false,
  });
  const order = query.data;
  const name = orderDisplayName(order);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { triggerRef: deleteTrigger, onCloseAutoFocus } = useDialogFocusReturn(
    () => headingRef.current,
  );
  const scope: MutationScope = { projectId, regionId };
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    if (pending || confirmation !== name) return;
    setPending(true);
    setError(null);
    const result = await deleteOrder(scope, order.id);
    if (!result.ok) {
      setError(result.error.message);
      setPending(false);
      return;
    }
    recordRemoval(result, name);
    // Load the list from Barbican instead of restoring prefetched order rows.
    window.location.replace(keyManagerListHref("secret-order"));
  };
  const { secretId, containerId } = getOrderResultIds(order);
  return (
    <div className="min-w-0 max-w-screen-xl space-y-6">
      <RecentResourceTracker kind="secret-order" id={order.id} name={name} />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 max-w-full items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-md border bg-muted/30">
            <ScrollText className="size-5 text-muted-foreground" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1
                ref={headingRef}
                tabIndex={-1}
                className="min-w-0 text-2xl font-semibold wrap-anywhere"
              >
                {name}
              </h1>
              <Badge variant="outline">{order.type}</Badge>
              <BarbicanStatus status={order.status} />
            </div>
            <p className="mt-1 font-mono text-sm wrap-anywhere text-muted-foreground">
              {order.id}
            </p>
          </div>
        </div>
        <Button
          ref={deleteTrigger}
          variant="destructive"
          aria-haspopup="dialog"
          onClick={() => setDeleteOpen(true)}
        >
          <Trash2 className="size-4" />
          Delete order
        </Button>
      </div>
      <div className="grid gap-6 xl:grid-cols-2">
        <DetailSection title="Order">
          <DetailField label="Name">{name}</DetailField>
          <DetailField label="ID" className="font-mono text-xs">
            {order.id}
          </DetailField>
          <DetailField label="Type">{order.type}</DetailField>
          <DetailField label="Status">{order.status}</DetailField>
          <DetailField label="Status detail">
            {orderStatusDetail(order) || "No status details reported"}
          </DetailField>
        </DetailSection>
        <DetailSection title="Result">
          <DetailField label="Generated secret">
            {secretId ? (
              <ResourceLink
                href={resourceDetailHref("secret", secretId)}
                prefetch={false}
              >
                {secretId}
              </ResourceLink>
            ) : (
              "Not available"
            )}
          </DetailField>
          <DetailField label="Generated container">
            {containerId ? (
              <ResourceLink
                href={resourceDetailHref("secret-container", containerId)}
                prefetch={false}
              >
                {containerId}
              </ResourceLink>
            ) : (
              "Not available"
            )}
          </DetailField>
          <DetailField label="Created">
            {formatUtcTimestamp(order.created)}
          </DetailField>
          <DetailField label="Updated">
            {formatUtcTimestamp(order.updated)}
          </DetailField>
          <DetailField label="Creator ID" className="font-mono text-xs">
            {order.creator_id}
          </DetailField>
        </DetailSection>
      </div>
      <DetailSection title="Requested key metadata">
        <div className="p-3">
          <JsonEditor
            label="Order metadata JSON"
            value={JSON.stringify(order.meta, null, 2)}
            errors={[]}
            height="260px"
            readOnly
          />
        </div>
      </DetailSection>
      <MutationConfirmationDialog
        open={deleteOpen}
        onOpenChange={(open) => {
          setDeleteOpen(open);
          if (!open) {
            setConfirmation("");
            setError(null);
          }
        }}
        onCloseAutoFocus={onCloseAutoFocus}
        onConfirm={remove}
        pending={pending}
        title="Delete key order?"
        description="Deleting this record does not delete generated secret or container resources."
        confirmLabel="Delete order"
        pendingLabel="Deleting order"
        confirmDisabled={confirmation !== name}
        error={error}
        variant="destructive"
      >
        <div className="space-y-2">
          <Label htmlFor="delete-order-detail-confirmation">
            Type <span className="font-mono wrap-anywhere">{name}</span> to
            confirm
          </Label>
          <Input
            id="delete-order-detail-confirmation"
            disabled={pending}
            value={confirmation}
            onChange={(event) => setConfirmation(event.target.value)}
          />
        </div>
      </MutationConfirmationDialog>
    </div>
  );
}
