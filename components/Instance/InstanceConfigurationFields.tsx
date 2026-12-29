"use client";

import { queryOptions, useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { DetailField } from "@/components/Instance/DetailFields";
import { ResourceDetailId } from "@/components/resources/ResourceDetailSections";
import { Button } from "@/components/ui/button";
import type { MutationScope } from "@/lib/mutations";
import { getNovaInstanceConfiguration } from "@/lib/openstack/nova-instance-configuration-actions";

export function instanceConfigurationQueryOptions(
  scope: MutationScope,
  id: string,
) {
  return queryOptions({
    queryKey: [scope.regionId, scope.projectId, "server", id, "configuration"],
    queryFn: () => getNovaInstanceConfiguration(scope, id),
    retry: false,
  });
}

export function InstanceConfigurationFields({
  scope,
  id,
}: {
  scope: MutationScope;
  id: string;
}) {
  const query = useQuery(instanceConfigurationQueryOptions(scope, id));
  const result = query.data;
  const error = result?.ok === false ? result.error : undefined;
  const configuration = result?.ok ? result.data : undefined;
  const hints =
    configuration?.status === "available"
      ? configuration.schedulerHints
      : undefined;
  const fallback = query.isPending ? (
    <span role="status" className="text-muted-foreground">
      Loading...
    </span>
  ) : configuration?.status === "unsupported" ? (
    <span
      className="text-muted-foreground"
      title={result?.ok ? result.message : undefined}
    >
      Not supported
    </span>
  ) : (
    <span className="text-muted-foreground" title={error?.message}>
      Unavailable
    </span>
  );
  const pin =
    configuration?.status === "available"
      ? !configuration.pinSupported
        ? "Not supported"
        : configuration.pinnedAvailabilityZone === null
          ? "Not pinned"
          : (configuration.pinnedAvailabilityZone ?? "Not reported")
      : fallback;
  return (
    <>
      <DetailField label="Pinned availability zone">{pin}</DetailField>
      <DetailField label="Instance hostname">
        {configuration?.status === "available"
          ? (configuration.hostname ?? "Not reported")
          : fallback}
        {!query.isPending && !configuration && error?.retryable !== false ? (
          <Button
            type="button"
            className="ml-1"
            variant="ghost"
            size="icon-xs"
            aria-label="Retry instance configuration"
            title="Retry instance configuration"
            loading={query.isFetching}
            onClick={() => void query.refetch()}
          >
            <RefreshCw />
          </Button>
        ) : null}
      </DetailField>
      {hints ? (
        <DetailField label="Requested scheduling hints" wrapLabel>
          <dl className="space-y-2">
            {[
              {
                label: "Server group",
                ids: hints.group ? [hints.group] : [],
                resource: "server group",
              },
              {
                label: "Same host as",
                ids: hints.sameHostIds,
                resource: "instance",
              },
              {
                label: "Different host from",
                ids: hints.differentHostIds,
                resource: "instance",
              },
            ].map(({ label, ids, resource }) =>
              ids.length ? (
                <div key={label}>
                  <dt>{label}</dt>
                  {ids.map((id) => (
                    <dd key={id}>
                      <ResourceDetailId
                        id={id}
                        label={`Copy ${resource} ID ${id}`}
                      />
                    </dd>
                  ))}
                </div>
              ) : null,
            )}
          </dl>
        </DetailField>
      ) : null}
    </>
  );
}
