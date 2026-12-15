import { S3Client } from '@aws-sdk/client-s3';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import { Agent } from 'https';
import { getActiveS3Credentials, getSession } from '@/lib/session';
import { getS3Endpoint, S3_REGION } from '@/lib/s3/endpoint';
import type { S3InventoryScope } from '@/lib/s3/inventory-scope';
import { assertS3SessionScope } from '@/lib/s3/session-scope';
import {
  ensureActiveProjectS3Credentials,
  S3ProjectRoleUnavailableError,
} from '@/lib/s3/session';
import { instrumentRgwClient } from '@/lib/s3/sdk-metrics';

export class S3AuthRequiredError extends Error {
  constructor() {
    super('S3 STS credentials missing or expired');
    this.name = 'S3AuthRequiredError';
  }
}

type GetS3ClientOptions = {
  allowCredentialRefresh?: boolean;
  maxAttempts?: number;
  expectedScope?: S3InventoryScope;
};

export async function getS3Client({
  allowCredentialRefresh = false,
  maxAttempts,
  expectedScope,
}: GetS3ClientOptions = {}): Promise<S3Client> {
  const session = await getSession();
  const assertScope = () => {
    if (expectedScope) assertS3SessionScope(session, expectedScope);
  };
  assertScope();
  let creds;
  try {
    creds = allowCredentialRefresh
      ? await ensureActiveProjectS3Credentials(session)
      : getActiveS3Credentials(session);
  } catch (error) {
    assertScope();
    if (error instanceof S3ProjectRoleUnavailableError) {
      throw new S3AuthRequiredError();
    }
    throw error;
  }
  assertScope();

  if (!creds) {
    throw new S3AuthRequiredError();
  }

  const endpoint = expectedScope
    ? await getS3Endpoint({
      regionId: expectedScope.regionId,
      token: session.keystoneProjectToken ?? session.keystone_unscoped_token ?? '',
    })
    : await getS3Endpoint();

  return instrumentRgwClient(new S3Client({
    endpoint,
    region: S3_REGION,
    forcePathStyle: true,
    maxAttempts,
    // RGW does not require the optional AWS SDK v3 request checksums. Keeping
    // them off also avoids aws-chunked checksum trailers for streamed uploads.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    credentials: {
      accessKeyId: creds.accessKeyId,
      secretAccessKey: creds.secretAccessKey,
      sessionToken: creds.sessionToken,
    },
    requestHandler: new NodeHttpHandler({
      httpsAgent: new Agent({
        rejectUnauthorized: process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0',
      }),
    }),
  }), 's3');
}
