import { queryOptions } from "@tanstack/react-query";
import type { MutationScope } from "@/lib/mutations";
import {
  getNovaServerGroup,
  listNovaServerGroups,
} from "@/lib/openstack/nova-server-group-actions";

export function serverGroupsQueryOptions(scope: MutationScope) {
  return queryOptions({
    queryKey: [scope.regionId, scope.projectId, "server-groups"],
    queryFn: () => listNovaServerGroups(scope),
  });
}

export function serverGroupQueryOptions(scope: MutationScope, id: string) {
  return queryOptions({
    queryKey: [...serverGroupsQueryOptions(scope).queryKey, id],
    queryFn: () => getNovaServerGroup(scope, id),
  });
}
