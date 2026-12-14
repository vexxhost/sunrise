"use client";

import { useRef } from "react";
import { useSuspenseQuery } from "@tanstack/react-query";
import { ListTree } from "lucide-react";

import {
  AddressGroupAddressActions,
  AddressGroupDetailActions,
} from "@/components/Network/AddressGroupDetailActions";
import { NeutronProjectSharing } from "@/components/Network/NeutronProjectSharing";
import { Badge } from "@/components/ui/badge";
import { CopyButton } from "@/components/ui/copy-button";
import { addressGroupQueryOptions } from "@/hooks/queries/useNetworks";

function DetailRow({
  label,
  value,
}: {
  label: string;
  value: React.ReactNode;
}) {
  return (
    <div className="grid gap-1 px-3 py-2.5 text-sm sm:grid-cols-[12rem_minmax(0,1fr)]">
      <span className="text-muted-foreground">{label}</span>
      <span className="min-w-0 break-words">{value}</span>
    </div>
  );
}

export function AddressGroupDetailClient({
  canManageSharing,
  id,
  owned,
  projectId,
  rbacSharingSupported,
  regionId,
}: {
  canManageSharing: boolean;
  id: string;
  owned: boolean;
  projectId: string;
  rbacSharingSupported: boolean;
  regionId: string;
}) {
  const addressesHeading = useRef<HTMLHeadingElement>(null);
  const group = useSuspenseQuery(
    addressGroupQueryOptions(regionId, projectId, id, rbacSharingSupported),
  );
  const optionalMetadata: Array<readonly [string, string | number]> = [];
  if (group.data.created_at) {
    optionalMetadata.push(["Created", group.data.created_at]);
  }
  if (group.data.updated_at) {
    optionalMetadata.push(["Updated", group.data.updated_at]);
  }
  if (group.data.revision_number !== undefined) {
    optionalMetadata.push(["Revision", group.data.revision_number]);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-start gap-2">
            <ListTree className="mt-1 size-5 shrink-0 text-muted-foreground" />
            <h2 className="min-w-0 text-xl font-semibold wrap-anywhere">
              {group.data.name || group.data.id}
            </h2>
            {!owned ? <Badge variant="outline">Shared</Badge> : null}
          </div>
          <p className="mt-1 max-w-2xl text-sm wrap-anywhere text-muted-foreground">
            {group.data.description || "No description"}
          </p>
        </div>
        {owned ? (
          <AddressGroupDetailActions
            group={group.data}
            projectId={projectId}
            regionId={regionId}
          />
        ) : (
          <Badge variant="outline">Read-only context</Badge>
        )}
      </div>
      {owned && rbacSharingSupported ? (
        <NeutronProjectSharing
          key={`${regionId}:${projectId}:${group.data.id}:sharing`}
          canManage={canManageSharing}
          resource="address_group"
          resourceId={group.data.id}
          resourceName={group.data.name}
          scope={{ regionId, projectId }}
        />
      ) : null}
      <section aria-labelledby="address-group-addresses" className="space-y-3">
        <div className="flex items-center gap-2">
          <h3
            ref={addressesHeading}
            id="address-group-addresses"
            tabIndex={-1}
            className="text-sm font-semibold"
          >
            Addresses
          </h3>
          <Badge variant="outline">{group.data.addresses.length}</Badge>
        </div>
        {group.data.addresses.length ? (
          <div className="divide-y rounded-md border">
            {group.data.addresses.map((address) => (
              <div
                key={address}
                className="flex min-h-11 items-center justify-between gap-3 px-3 py-2"
              >
                <span className="break-all font-mono text-sm">{address}</span>
                <div className="flex shrink-0 items-center gap-1">
                  <CopyButton value={address} label="Copy address" />
                  {owned ? (
                    <AddressGroupAddressActions
                      address={address}
                      addressesHeading={addressesHeading}
                      groupId={group.data.id}
                      projectId={projectId}
                      regionId={regionId}
                    />
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="rounded-md border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
            No addresses are configured.
          </div>
        )}
      </section>
      <section className="space-y-3">
        <h3 className="text-sm font-semibold">Metadata</h3>
        <div className="divide-y rounded-md border">
          <DetailRow label="ID" value={group.data.id} />
          <DetailRow
            label="Project ID"
            value={
              group.data.project_id || group.data.tenant_id || "Not reported"
            }
          />
          {optionalMetadata.map(([label, value]) => (
            <DetailRow key={label} label={label} value={value} />
          ))}
        </div>
      </section>
    </div>
  );
}
