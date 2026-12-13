"use client";

import { useState } from "react";
import {
  nextObjectPageToken,
  type S3ObjectPageCursor,
} from "@/lib/s3/object-pagination";

export function useS3ObjectPages(scope: string) {
  const [stored, setStored] = useState({
    scope,
    visited: [] as string[],
    revision: 0,
  });
  const state =
    stored.scope === scope
      ? stored
      : { scope, visited: [], revision: stored.revision + 1 };
  if (state !== stored) setStored(state);

  return {
    pageNumber: state.visited.length + 1,
    continuationToken: state.visited.at(-1),
    selectionScope: JSON.stringify([scope, state.revision]),
    nextToken: (page: S3ObjectPageCursor | undefined) =>
      nextObjectPageToken(page, state.visited),
    next: (token: string) =>
      setStored((current) =>
        current === state && !current.visited.includes(token)
          ? {
              ...current,
              visited: [...current.visited, token],
              revision: current.revision + 1,
            }
          : current,
      ),
    previous: () =>
      setStored((current) =>
        current === state && current.visited.length
          ? {
              ...current,
              visited: current.visited.slice(0, -1),
              revision: current.revision + 1,
            }
          : current,
      ),
    reset: () =>
      setStored((current) =>
        current.scope === scope
          ? { ...current, visited: [], revision: current.revision + 1 }
          : current,
      ),
  };
}
