import { queryOptions } from "@tanstack/react-query";
import type { MutationScope } from "@/lib/mutations";
import {
  getNovaServerGroup,
  getNovaServerGroupMembers,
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

export function serverGroupMembersQueryOptions(scope: MutationScope, id: string, memberIds: readonly string[]) {
  return queryOptions({
    queryKey: [...serverGroupQueryOptions(scope, id).queryKey, "members", memberIds],
    queryFn: () => getNovaServerGroupMembers(scope, id, memberIds),
    enabled: memberIds.length > 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
}
