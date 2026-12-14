"use client";

import { ChevronDown } from "lucide-react";

import { ResourceDetailId } from "@/components/resources/ResourceDetailSections";
import { CopyButton } from "@/components/ui/copy-button";
import type { OpenStackFeatureSupport } from "@/lib/openstack/capabilities";
import {
  inspectNeutronPortResourceRequest,
  type NeutronPortResourceRequestGroup,
} from "@/lib/openstack/neutron-port-resource-requests";

function groupLabel(index: number) {
  return `Request group ${index + 1}`;
}

function RequestGroupFacts({
  group,
}: {
  group: NeutronPortResourceRequestGroup;
}) {
  const { id, resources, required } = group;
  return (
    <dl className="@container/placement min-w-0 space-y-3">
      {id && (
        <div>
          <dt className="text-xs font-medium text-muted-foreground">
            Group ID
          </dt>
          <dd className="mt-1">
            <ResourceDetailId id={id} label="Copy request group ID" />
          </dd>
        </div>
      )}
      {resources.length > 0 && (
        <div>
          <dt className="text-xs font-medium text-muted-foreground">
            Resources
          </dt>
          <dd className="mt-1 min-w-0">
            <dl className="divide-y border-y">
              {resources.map(({ resourceClass, amount }) => (
                <div
                  key={resourceClass}
                  className="grid gap-1 py-1.5 @min-[24rem]/placement:grid-cols-[minmax(0,1fr)_auto] @min-[24rem]/placement:items-center @min-[24rem]/placement:gap-3"
                >
                  <dt className="min-w-0 font-mono text-xs wrap-anywhere">
                    {resourceClass}
                  </dt>
                  <dd className="flex items-center gap-1 font-mono text-xs tabular-nums">
                    <span className="min-w-0 wrap-anywhere">
                      {amount.toLocaleString("en-US")}
                    </span>
                    <CopyButton
                      size="icon-xs"
                      label={`Copy resource requirement ${resourceClass}`}
                      value={`${resourceClass}=${amount}`}
                      className="shrink-0 text-muted-foreground"
                    />
                  </dd>
                </div>
              ))}
            </dl>
          </dd>
        </div>
      )}
      {required.length > 0 && (
        <div>
          <dt className="text-xs font-medium text-muted-foreground">
            Required traits
          </dt>
          <dd className="mt-1 min-w-0">
            <ul className="divide-y border-y">
              {[...new Set(required)].map((trait) => (
                <li key={trait} className="py-1.5">
                  <ResourceDetailId id={trait} label={`Copy trait ${trait}`} />
                </li>
              ))}
            </ul>
          </dd>
        </div>
      )}
    </dl>
  );
}

export function PortPlacementRequirements({
  port,
  support,
}: {
  port: { resource_request?: unknown };
  support: OpenStackFeatureSupport;
}) {
  const { reported, request } = inspectNeutronPortResourceRequest(port);
  if (support.status === "unsupported" && !request) return null;

  const groups = request?.groups ?? [];
  const members = request?.sameSubtree ?? [];
  return (
    <section
      aria-labelledby="port-placement-requirements-heading"
      className="space-y-3"
    >
      <h3
        id="port-placement-requirements-heading"
        className="text-sm font-semibold"
      >
        Placement requirements
      </h3>
      {request ? (
        <div className="divide-y border-y">
          {request.format === "legacy" ? (
            <div className="space-y-2 py-3">
              <h4 className="text-sm font-medium">Ungrouped request</h4>
              <RequestGroupFacts group={request.groups[0]} />
            </div>
          ) : (
            groups.map((group, index) => {
              const traitCount = new Set(group.required).size;
              return (
                <details
                  key={JSON.stringify([group.id, index])}
                  className="group min-w-0"
                  open={groups.length === 1}
                >
                  <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-1 py-2 text-sm hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                    <ChevronDown
                      className="size-4 shrink-0 group-open:rotate-180"
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1 font-medium">
                      {groupLabel(index)}
                    </span>
                    <span className="text-right text-xs text-muted-foreground tabular-nums">
                      {group.resources.length}{" "}
                      {group.resources.length === 1 ? "resource" : "resources"},{" "}
                      {traitCount} {traitCount === 1 ? "trait" : "traits"}
                    </span>
                  </summary>
                  <div className="min-w-0 border-t px-3 py-3">
                    <RequestGroupFacts group={group} />
                  </div>
                </details>
              );
            })
          )}
          {members.length > 0 && (
            <div className="space-y-2 px-1 py-3">
              <h4 className="text-sm font-medium">
                Same resource-provider subtree
              </h4>
              <ul className="space-y-2">
                {[...new Set(members)].map((id) => {
                  const index =
                    request.format === "grouped"
                      ? groups.findIndex((group) => group.id === id)
                      : -1;
                  return (
                    <li key={id} className="min-w-0">
                      {index >= 0 && (
                        <p className="text-xs font-medium text-muted-foreground">
                          {groupLabel(index)}
                        </p>
                      )}
                      <ResourceDetailId
                        id={id}
                        label="Copy subtree member ID"
                      />
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      ) : (
        <p className="rounded-md border px-3 py-6 text-center text-sm text-muted-foreground">
          {reported
            ? "No Placement resources requested."
            : "Placement requirements were not returned. Cloud policy may restrict access to this field."}
        </p>
      )}
    </section>
  );
}
