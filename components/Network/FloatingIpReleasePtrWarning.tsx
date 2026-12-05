"use client";

import { useQuery } from "@tanstack/react-query";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import {
  floatingIpReverseDnsQueryOptions,
  type FloatingIpReverseDnsTarget,
} from "@/hooks/queries/useFloatingIpReverseDns";
import type { DesignateScope } from "@/lib/openstack/designate-server";
import { editableFloatingIpPtrState } from "@/lib/openstack/floating-ip-dns";

export function FloatingIpReleasePtrWarning({
  scope,
  target,
}: {
  scope: DesignateScope;
  target: FloatingIpReverseDnsTarget;
}) {
  const {
    data: ptr,
    isError,
    isFetching,
    isPending,
  } = useQuery({
    ...floatingIpReverseDnsQueryOptions(scope, target),
    refetchOnMount: "always",
  });
  const state = ptr ? editableFloatingIpPtrState(ptr) : null;

  if ((isFetching || isPending) && !ptr?.name) {
    return (
      <MutationAlert variant="info" title="Reverse DNS (PTR)">
        Checking reverse DNS. A configured PTR may remain after release.
      </MutationAlert>
    );
  }
  if (isError || !ptr || (!ptr.name && state !== "empty")) {
    return (
      <MutationAlert variant="warning" title="Reverse DNS (PTR)">
        Reverse DNS could not be confirmed. A configured PTR may remain after
        release.
      </MutationAlert>
    );
  }
  if (!ptr.name) return null;

  return (
    <MutationAlert variant="warning" title="Reverse DNS (PTR)">
      {isFetching
        ? "Last known PTR target: "
        : "This address has a PTR pointing to "}
      <code className="[overflow-wrap:anywhere]">{ptr.name}</code>. It may
      remain after release.
      {!isFetching && state === "configured" && ptr.writeAccess === "allowed"
        ? " Clear it before releasing."
        : null}
    </MutationAlert>
  );
}
