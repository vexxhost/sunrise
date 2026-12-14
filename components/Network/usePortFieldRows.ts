"use client";

import { useLayoutEffect, useRef } from "react";

export function usePortFieldRows<Row>(
  rows: Row[],
  onChange: (rows: Row[]) => void,
) {
  const sectionRef = useRef<HTMLElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<{ count: number; index: number } | null>(null);
  const count = rows.length;

  useLayoutEffect(() => {
    const request = pendingFocus.current;
    pendingFocus.current = null;
    if (request?.count !== count) return;

    const target =
      count === 0
        ? addButtonRef.current
        : sectionRef.current?.querySelectorAll<HTMLInputElement>(
            "[data-port-row-focus]",
          )[request.index];
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [count]);

  return {
    sectionRef,
    addButtonRef,
    addRow: (row: Row) => {
      pendingFocus.current = { count: count + 1, index: count };
      onChange([...rows, row]);
    },
    removeRow: (index: number) => {
      pendingFocus.current = {
        count: count - 1,
        index: Math.max(0, Math.min(index, count - 2)),
      };
      onChange(rows.filter((_, rowIndex) => rowIndex !== index));
    },
  };
}
