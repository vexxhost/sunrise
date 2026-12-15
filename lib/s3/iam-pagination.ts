const MAX_IAM_PAGES = 20;

export class IncompleteIamListError extends Error {
  constructor() {
    super("Object Storage IAM did not return a complete list.");
    this.name = "IncompleteIamListError";
  }
}

export function iamListPageCursor({
  allowUnpaginated = false,
}: {
  allowUnpaginated?: boolean;
} = {}) {
  const seen = new Set<string>();

  return ({
    IsTruncated,
    Marker,
  }: {
    IsTruncated?: boolean;
    Marker?: string;
  }) => {
    // RGW omits both fields on legacy, unpaginated detail lists.
    if (
      !Marker &&
      (IsTruncated === false ||
        (allowUnpaginated && IsTruncated === undefined && seen.size === 0))
    ) {
      return undefined;
    }

    if (
      IsTruncated !== true ||
      !Marker?.trim() ||
      seen.has(Marker) ||
      seen.size >= MAX_IAM_PAGES - 1
    ) {
      throw new IncompleteIamListError();
    }
    seen.add(Marker);
    return Marker;
  };
}
