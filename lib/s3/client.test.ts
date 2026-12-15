import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ListBucketsCommand } from '@aws-sdk/client-s3';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { metricsRegistry, resetMetricsForTests } from '@/lib/metrics';

const mocks = vi.hoisted(() => {
  class S3ProjectRoleUnavailableError extends Error {}

  return {
    ensureActiveProjectS3Credentials: vi.fn(),
    getActiveS3Credentials: vi.fn(),
    getS3Endpoint: vi.fn(),
    getSession: vi.fn(),
    S3ProjectRoleUnavailableError,
  };
});

vi.mock('@/lib/session', () => ({
  getActiveS3Credentials: mocks.getActiveS3Credentials,
  getSession: mocks.getSession,
  normalizeProjectId: (id?: string) => id?.replace(/-/g, '').toLowerCase() ?? '',
}));

vi.mock('@/lib/s3/endpoint', () => ({
  getS3Endpoint: mocks.getS3Endpoint,
  S3_REGION: 'RegionOne',
}));

vi.mock('@/lib/s3/session', () => ({
  ensureActiveProjectS3Credentials:
    mocks.ensureActiveProjectS3Credentials,
  S3ProjectRoleUnavailableError: mocks.S3ProjectRoleUnavailableError,
}));

import { getS3Client, S3AuthRequiredError } from '@/lib/s3/client';
import { S3InventoryScopeError } from '@/lib/s3/inventory-scope';

const expectedScope = {
  projectId: 'projectid',
  regionId: 'RegionOne',
  roleArn: 'arn:aws:iam::RGW1:role/InventoryRole',
};

const credentials = {
  accessKeyId: 'access-key',
  secretAccessKey: 'secret-key',
  sessionToken: 'session-token',
  expiration: Date.now() + 3_600_000,
  projectId: 'project-id',
};

describe('getS3Client', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('SUNRISE_METRICS_ENABLED', 'true');
    resetMetricsForTests();
    mocks.getS3Endpoint.mockResolvedValue('https://object.example.test');
  });

  afterEach(() => {
    resetMetricsForTests();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('uses existing credentials without refreshing by default', async () => {
    const session = { projectId: 'project-id' };
    mocks.getSession.mockResolvedValue(session);
    mocks.getActiveS3Credentials.mockReturnValue(credentials);

    const client = await getS3Client();

    expect(mocks.getActiveS3Credentials).toHaveBeenCalledWith(session);
    expect(mocks.ensureActiveProjectS3Credentials).not.toHaveBeenCalled();
    expect(await client.config.requestChecksumCalculation()).toBe(
      'WHEN_REQUIRED'
    );
    client.destroy();
  });

  it('signs and parses a real S3 ListBuckets HTTP exchange', async () => {
    let requestMethod: string | undefined;
    let requestUrl: string | undefined;
    let requestAuthorization: string | undefined;
    let requestSessionToken: string | undefined;

    const responseBody = `<?xml version="1.0" encoding="UTF-8"?>
<ListAllMyBucketsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
  <Owner>
    <ID>rgw-owner-id</ID>
    <DisplayName>sunrise-test</DisplayName>
  </Owner>
  <Buckets>
    <Bucket>
      <Name>project-artifacts</Name>
      <CreationDate>2026-08-29T10:00:00.000Z</CreationDate>
    </Bucket>
  </Buckets>
</ListAllMyBucketsResult>`;

    const server = createServer((request, response) => {
      requestMethod = request.method;
      requestUrl = request.url;
      requestAuthorization = request.headers.authorization;
      requestSessionToken = request.headers['x-amz-security-token'] as
        | string
        | undefined;

      response.writeHead(200, {
        'content-type': 'application/xml',
        'content-length': Buffer.byteLength(responseBody),
        'x-amz-request-id': 'sunrise-request-id',
      });
      response.end(responseBody);
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });

    const address = server.address() as AddressInfo;
    mocks.getS3Endpoint.mockResolvedValue(
      `http://127.0.0.1:${address.port}`
    );
    mocks.getSession.mockResolvedValue({ projectId: 'project-id' });
    mocks.getActiveS3Credentials.mockReturnValue(credentials);

    const client = await getS3Client();

    try {
      const result = await client.send(new ListBucketsCommand({}));

      expect(result.Owner).toEqual({
        ID: 'rgw-owner-id',
        DisplayName: 'sunrise-test',
      });
      expect(result.Buckets).toEqual([
        {
          Name: 'project-artifacts',
          CreationDate: new Date('2026-08-29T10:00:00.000Z'),
        },
      ]);
      expect(result.$metadata.requestId).toBe('sunrise-request-id');
      expect(requestMethod).toBe('GET');
      expect(requestUrl).toBe('/?x-id=ListBuckets');
      expect(requestAuthorization).toMatch(
        /^AWS4-HMAC-SHA256 Credential=access-key\/\d{8}\/RegionOne\/s3\/aws4_request,/
      );
      expect(requestSessionToken).toBe('session-token');
      expect(await metricsRegistry()!.metrics()).toContain(
        'sunrise_rgw_requests_total{api="s3",operation="ListBuckets",outcome="success",status_code="200"} 1'
      );
    } finally {
      client.destroy();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });

  it('refreshes credentials only when explicitly allowed', async () => {
    const session = { projectId: 'project-id' };
    mocks.getSession.mockResolvedValue(session);
    mocks.ensureActiveProjectS3Credentials.mockResolvedValue(credentials);

    const client = await getS3Client({ allowCredentialRefresh: true });

    expect(mocks.ensureActiveProjectS3Credentials).toHaveBeenCalledWith(session);
    expect(mocks.getActiveS3Credentials).not.toHaveBeenCalled();
    client.destroy();
  });

  it('requires authentication when no current credentials are available', async () => {
    mocks.getSession.mockResolvedValue({ projectId: 'project-id' });
    mocks.getActiveS3Credentials.mockReturnValue(undefined);

    await expect(getS3Client()).rejects.toBeInstanceOf(S3AuthRequiredError);
    expect(mocks.ensureActiveProjectS3Credentials).not.toHaveBeenCalled();
  });

  it.each([
    { projectId: 'otherproject' },
    { regionId: 'RegionTwo' },
    { roleArn: 'arn:aws:iam::RGW1:role/OtherRole' },
  ])('does not open a client for a stale inventory scope: %j', async (changed) => {
    mocks.getSession.mockResolvedValue({
      projectId: 'project-id',
      regionId: expectedScope.regionId,
      s3ProjectRoles: { projectid: expectedScope.roleArn },
    });

    await expect(getS3Client({
      allowCredentialRefresh: true,
      expectedScope: { ...expectedScope, ...changed },
    })).rejects.toBeInstanceOf(S3InventoryScopeError);
    expect(mocks.ensureActiveProjectS3Credentials).not.toHaveBeenCalled();
    expect(mocks.getS3Endpoint).not.toHaveBeenCalled();
  });

  it('rechecks the inventory role after refreshing credentials', async () => {
    const session = {
      projectId: 'project-id',
      regionId: expectedScope.regionId,
      s3ProjectRoles: { projectid: expectedScope.roleArn },
    };
    mocks.getSession.mockResolvedValue(session);
    mocks.ensureActiveProjectS3Credentials.mockImplementation(async () => {
      session.s3ProjectRoles.projectid = 'arn:aws:iam::RGW1:role/RefreshedRole';
      return credentials;
    });

    await expect(getS3Client({
      allowCredentialRefresh: true,
      expectedScope,
    })).rejects.toBeInstanceOf(S3InventoryScopeError);
    expect(mocks.getS3Endpoint).not.toHaveBeenCalled();
  });

  it('resolves the endpoint using the same scoped session as the credentials', async () => {
    mocks.getSession.mockResolvedValue({
      projectId: 'project-id',
      regionId: expectedScope.regionId,
      s3ProjectRoles: { projectid: expectedScope.roleArn },
      keystoneProjectToken: 'scoped-token',
    });
    mocks.getActiveS3Credentials.mockReturnValue(credentials);
    const client = await getS3Client({ expectedScope });
    expect(mocks.getS3Endpoint).toHaveBeenCalledWith({
      regionId: expectedScope.regionId, token: 'scoped-token',
    });
    client.destroy();
  });

  it('routes a revoked project role through credential recovery', async () => {
    mocks.getSession.mockResolvedValue({ projectId: 'project-id' });
    mocks.ensureActiveProjectS3Credentials.mockRejectedValue(
      new mocks.S3ProjectRoleUnavailableError()
    );

    await expect(
      getS3Client({ allowCredentialRefresh: true })
    ).rejects.toBeInstanceOf(S3AuthRequiredError);
  });

  it('does not record RGW requests when backend selection rejects S3', async () => {
    mocks.getSession.mockResolvedValue({ projectId: 'project-id' });
    mocks.getActiveS3Credentials.mockReturnValue(credentials);
    mocks.getS3Endpoint.mockRejectedValue(
      new Error('Swift is the selected Object Storage backend')
    );

    await expect(getS3Client()).rejects.toThrow('Swift is the selected');

    expect(await metricsRegistry()!.metrics()).not.toContain(
      'sunrise_rgw_requests_total{'
    );
  });
});
