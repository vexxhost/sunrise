import type { Server } from "@/types/openstack";

export interface NovaServerPage {
  servers: Server[];
  nextCursor: string | null;
}

export interface NovaServerCollection extends NovaServerPage {
  generation: string;
  loadedCursors: string[];
}

export function appendNovaServerPage(
  collection: NovaServerCollection | undefined,
  request: { generation: string; cursor: string },
  page: NovaServerPage,
): NovaServerCollection | undefined {
  if (
    !collection ||
    collection.generation !== request.generation ||
    collection.nextCursor !== request.cursor
  ) {
    return collection;
  }

  const seenIds = new Set(collection.servers.map(({ id }) => id.toLowerCase()));
  const newServers = page.servers.filter(({ id }) => {
    const key = id.toLowerCase();
    if (seenIds.has(key)) return false;
    seenIds.add(key);
    return true;
  });
  return {
    ...collection,
    servers: [...collection.servers, ...newServers],
    nextCursor: page.nextCursor,
    loadedCursors: [...collection.loadedCursors, request.cursor],
  };
}
