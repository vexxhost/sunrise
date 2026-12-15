"use client";

import { useEffect, useRef, useState } from "react";
import type { BrowserObjectRow } from "@/lib/s3/browser-objects";
import {
  selectionSizeProblem,
  type SelectionSize,
  type SelectionSizeProblem,
  type SelectionSizeResult,
} from "@/lib/s3/selection-size";

export type SelectionSizeState = { label: string } & (
  | { status: "pending" }
  | { status: "ready"; size: SelectionSize }
  | { status: "failed"; problem: SelectionSizeProblem; rows: BrowserObjectRow[] }
);

export function useS3SelectionSize(
  scope: string | null,
  readSize: (rows: BrowserObjectRow[], signal: AbortSignal) => Promise<SelectionSizeResult>,
) {
  const [stored, setStored] = useState<{ scope: string | null; state: SelectionSizeState | null }>({ scope, state: null });
  if (stored.scope !== scope) setStored({ scope, state: null });
  const current = useRef<{ scope: string; controller: AbortController } | null>(null);
  useEffect(() => {
    return () => {
      if (current.current?.scope === scope) {
        current.current.controller.abort();
        current.current = null;
      }
    };
  }, [scope]);

  const state = stored.scope === scope ? stored.state : null;
  const calculate = async (rows: BrowserObjectRow[]) => {
    if (!scope || !rows.length || current.current?.scope === scope) return;
    const request = { scope, controller: new AbortController() };
    current.current?.controller.abort();
    current.current = request;
    const label = rows.length === 1 ? rows[0].name : `${rows.length} selected items`;
    setStored({ scope, state: { status: "pending", label } });
    let result: SelectionSizeResult;
    try {
      result = await readSize(rows, request.controller.signal);
    } catch (error) {
      result = { ok: false, problem: selectionSizeProblem(error) };
    }
    if (current.current !== request) return;
    current.current = null;
    setStored({
      scope,
      state: result.ok
        ? { status: "ready", label, size: result.size }
        : { status: "failed", label, problem: result.problem, rows },
    });
  };

  return {
    state,
    busy: state?.status === "pending",
    calculate,
    retry: () => { if (state?.status === "failed") void calculate(state.rows); },
  };
}
