import "server-only";

import { mutationFailure, mutationSuccess, type MutationResult } from "@/lib/mutations";
import { listCinderBackupPage } from "./cinder-backup-read-actions";

type Backup = Extract<Awaited<ReturnType<typeof listCinderBackupPage>>, { ok: true }>["data"]["backups"][number];
const maxReadbackPages = 10;

export async function findCinderBackupInventoryEntry(
  scope: unknown,
  target: { id: string; volumeId: string | null; name: string | null },
): Promise<MutationResult<Backup | "not-listed" | "unverified">> {
  // Unlike backup detail, this list proves project membership even if Cinder hides the owner field.
  let cursor: string | null = null;
  const seen = new Set<string>();
  for (let page = 1; ; page++) {
    const result = await listCinderBackupPage(scope, cursor, target.volumeId, null, target.name);
    if (!result.ok) {
      // The next poll starts over if concurrent deletion removed the marker.
      return cursor && result.error.code === "not-found"
        ? mutationFailure({ ...result.error, retryable: true }, result.scope)
        : result;
    }
    const { backups, nextCursor } = result.data;
    const matched = backups.find(({ id }) => id === target.id);
    if (matched || !nextCursor || page === maxReadbackPages || seen.has(nextCursor)) {
      return mutationSuccess({
        scope: result.scope, data: matched ?? (nextCursor ? "unverified" : "not-listed"), message: "Backup inventory checked.",
      });
    }
    seen.add(nextCursor);
    cursor = nextCursor;
  }
}
