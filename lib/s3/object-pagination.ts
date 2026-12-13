export const S3_OBJECT_PAGE_SIZE = 50;

export type S3ObjectPageCursor = {
  isTruncated: boolean;
  nextContinuationToken: string | null;
};

export function nextObjectPageToken(
  page: S3ObjectPageCursor | undefined,
  visited: readonly string[],
): string | undefined {
  const token = page?.nextContinuationToken;
  return page?.isTruncated && token && !visited.includes(token)
    ? token
    : undefined;
}
