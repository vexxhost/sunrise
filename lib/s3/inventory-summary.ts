type ReadableInventory<Key extends string> = {
  ok: true;
  accessDenied?: boolean;
} & Record<Key, readonly unknown[]>;

export function summarizeS3Inventory<Key extends string>(
  result: ReadableInventory<Key> | { ok: false },
  key: Key,
) {
  if (!result.ok) return { count: null, listing: "Unavailable" } as const;
  if (result.accessDenied) return { count: null, listing: "Denied" } as const;
  return { count: result[key].length, listing: "Allowed" } as const;
}
