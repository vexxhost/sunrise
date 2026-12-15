import { ListBucketsCommand, type S3Client } from '@aws-sdk/client-s3';

const MAX_BUCKET_LIST_PAGES = 20;

export class IncompleteBucketListError extends Error {
  constructor() {
    super('Object Storage did not return a complete bucket list.');
    this.name = 'IncompleteBucketListError';
  }
}

export async function* readBucketListPages(client: S3Client) {
  const names = new Set<string>();
  const seenTokens = new Set<string>();
  let owner: { id: string; displayName?: string } | undefined;
  let token: string | undefined;

  for (let page = 0; page < MAX_BUCKET_LIST_PAGES; page++) {
    const response = await client.send(
      new ListBucketsCommand(token ? { ContinuationToken: token } : {}),
    );
    const ownerId = response.Owner?.ID;
    if (
      !ownerId?.trim() ||
      (owner && owner.id !== ownerId) ||
      response.Prefix ||
      !Array.isArray(response.Buckets)
    ) {
      throw new IncompleteBucketListError();
    }

    owner ??= { id: ownerId, displayName: response.Owner?.DisplayName };
    const buckets = response.Buckets.map(({ Name, CreationDate }) => {
      if (!Name?.trim() || names.has(Name)) throw new IncompleteBucketListError();
      names.add(Name);
      return { name: Name, creationDate: CreationDate };
    });

    // A positive match does not require checking an unused continuation.
    yield { owner, buckets };

    token = response.ContinuationToken;
    if (!token) return;
    if (!token.trim() || seenTokens.has(token)) throw new IncompleteBucketListError();
    seenTokens.add(token);
  }
  throw new IncompleteBucketListError();
}
