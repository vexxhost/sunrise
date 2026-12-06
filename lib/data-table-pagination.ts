export const DATA_TABLE_PAGE_SIZES = [10, 25, 50] as const;
export const MAX_DATA_TABLE_PAGE_SIZE = Math.max(...DATA_TABLE_PAGE_SIZES);

export function clampDataTablePageIndex(pageIndex: number, pageCount: number) {
  return Math.min(pageIndex, Math.max(0, pageCount - 1));
}
