import { useCallback, useState } from "react";

export function useVisibleTableRowIds() {
  const [ids, setIds] = useState<string[]>([]);
  const onPageRowsChange = useCallback((rows: readonly { id: string }[]) => {
    const next = rows.map(({ id }) => id);
    // History navigation can recreate the row model without changing the page.
    setIds((current) =>
      current.length === next.length &&
      current.every((id, index) => id === next[index])
        ? current
        : next,
    );
  }, []);

  return [ids, onPageRowsChange] as const;
}
