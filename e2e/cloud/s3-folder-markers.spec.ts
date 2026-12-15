import { randomUUID } from "node:crypto";
import {
  DeleteObjectCommand,
  GetBucketVersioningCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  ListObjectVersionsCommand,
  PutBucketVersioningCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const enabled = (process.env.SUNRISE_E2E_CLOUD_MUTATIONS ?? "")
  .split(",").some((value) => value.trim() === "s3-folder-markers");
const project = process.env.SUNRISE_E2E_CLOUD_BUCKET_PROJECT;
const proxyUrl = process.env.SUNRISE_E2E_CLOUD_S3_PROXY_URL;
const endpointUrl = process.env.SUNRISE_E2E_CLOUD_S3_ENDPOINT;
const profile = process.env.SUNRISE_E2E_CLOUD_S3_PROFILE;
const keys = ["occupied-unversioned/", "occupied-versioned/"] as const;
const allowedKeys = new Set<string>(keys);
const occupiedMessage = "A folder or object already exists at that path. Nothing was overwritten.";

// The direct browser obtains STS credentials through a request in this test.
test.use({ trace: "off", screenshot: "off", video: "off" });
test.skip(
  !enabled || !project || !proxyUrl || !endpointUrl || !profile,
  "Opt in to s3-folder-markers and configure the project, proxy origin, RGW endpoint, and test S3 profile",
);

function projectButton(page: Page) {
  return page.getByRole("button", { name: /^Project: / });
}

async function selectProject(page: Page, name: string) {
  const trigger = projectButton(page);
  if ((await trigger.getAttribute("aria-label")) !== `Project: ${name}`) {
    await trigger.click();
    await page.getByRole("menuitemradio", { name, exact: true }).click();
  }
  await expect(trigger).toHaveAttribute("aria-label", `Project: ${name}`);
}

async function verifyOccupiedPath(page: Page, base: URL, bucket: string, key: string, endpoint?: URL) {
  const modePath = endpoint ? "/direct" : "";
  const url = new URL(`/object-storage/buckets/${bucket}${modePath}`, base);
  await page.goto(url.href);
  await expect(page).toHaveURL(url.href);
  await expect(projectButton(page)).toHaveAttribute("aria-label", `Project: ${project}`);
  const table = page.getByRole("table", { name: "objects", exact: true });
  await expect(table.getByRole("link", { name: key, exact: true })).toBeVisible();
  const draft = page.getByRole("textbox", { name: "Folder name", exact: true });
  await draft.fill(key.slice(0, -1));
  const submit = page.getByRole("button", { name: "Create", exact: true });
  if (endpoint) {
    const request = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.origin === endpoint.origin &&
        url.pathname === `/${bucket}/${key}` && response.request().method() === "PUT";
    });
    await submit.click();
    expect((await request).status()).toBe(412);
  } else {
    await submit.click();
  }
  await expect(page.getByText(occupiedMessage, { exact: true })).toBeVisible();
  await expect(draft).toHaveValue(key.slice(0, -1));
}

async function cleanObjects(client: S3Client, bucket: string) {
  const versioning = await client.send(new GetBucketVersioningCommand({ Bucket: bucket }));
  if (versioning.Status) {
    const result = await client.send(new ListObjectVersionsCommand({ Bucket: bucket, MaxKeys: 100 }));
    const entries = [...(result.Versions ?? []), ...(result.DeleteMarkers ?? [])];
    if (result.IsTruncated || entries.some(({ Key, VersionId }) => !Key || !allowedKeys.has(Key) || !VersionId)) {
      throw new Error(`Unexpected versions in ${bucket}; left them intact`);
    }
    for (const { Key, VersionId } of entries)
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key, VersionId }));
    return;
  }
  const result = await client.send(new ListObjectsV2Command({ Bucket: bucket, MaxKeys: 100 }));
  const entries = result.Contents ?? [];
  if (result.IsTruncated || entries.some(({ Key }) => !Key || !allowedKeys.has(Key))) {
    throw new Error(`Unexpected objects in ${bucket}; left them intact`);
  }
  for (const { Key } of entries)
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key }));
}

test("S3 direct and proxy folder creation preserves existing objects with and without versioning", async ({
  page, context, baseURL,
}, testInfo) => {
  test.setTimeout(180_000);
  const origin = new URL(baseURL!);
  const proxy = new URL(proxyUrl!);
  expect(proxy.hostname).toBe(origin.hostname);
  const endpoint = new URL(endpointUrl!);
  if (!["http:", "https:"].includes(endpoint.protocol) || endpoint.username || endpoint.password) {
    throw new Error("Provide an RGW endpoint URL without credentials");
  }
  const client = new S3Client({
    endpoint: endpoint.href, profile: profile!, region: "us-east-1", forcePathStyle: true, maxAttempts: 1,
  });
  const bucket = `sunrise-e2e-folder-${randomUUID()}`;
  testInfo.annotations.push({ type: "disposable bucket", description: bucket });
  const bucketList = new URL("/object-storage/buckets", origin);
  const bucketTable = page.getByRole("table", { name: "buckets", exact: true });
  const bucketLink = bucketTable.getByRole("link", { name: bucket, exact: true });
  let created = false;
  let testFailure: unknown;
  const cleanupFailures: unknown[] = [];
  try {
    await client.config.credentials();
    await selectProject(page, project!);
    await page.goto(bucketList.href);
    await expect(projectButton(page)).toHaveAttribute("aria-label", `Project: ${project}`);
    await page.getByRole("button", { name: "Create bucket", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Create bucket" });
    await dialog.getByRole("textbox", { name: "Bucket name" }).fill(bucket);
    await dialog.getByRole("button", { name: "Create bucket", exact: true }).click();
    await expect(dialog).toBeHidden();
    created = true;
    await expect(bucketLink).toBeVisible();
    // Keep the intentional 412 console response separate from the main page's diagnostics.
    const [directPage, proxyPage] = await Promise.all([context.newPage(), context.newPage()]);
    try {
      for (const [index, key] of keys.entries()) {
        await test.step(`Preserve the ${index ? "versioned" : "unversioned"} object`, async () => {
          if (index) {
            await client.send(new PutBucketVersioningCommand({
              Bucket: bucket,
              VersioningConfiguration: { Status: "Enabled" },
            }));
            await expect.poll(async () => (await client.send(new GetBucketVersioningCommand({ Bucket: bucket }))).Status)
              .toBe("Enabled");
          }
          const bytes = `Keep this disposable object: ${key}`;
          const seeded = await client.send(new PutObjectCommand({
            Bucket: bucket, Key: key, Body: bytes, IfNoneMatch: "*",
          }));
          if (index) expect(seeded.VersionId).toBeTruthy();

          for (const [target, base, direct] of [
            [directPage, origin, true],
            [proxyPage, proxy, false],
          ] as const) {
            await verifyOccupiedPath(target, base, bucket, key, direct ? endpoint : undefined);
            const current = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
            expect(await current.Body?.transformToString()).toBe(bytes);
            expect(current.ETag).toBe(seeded.ETag);
            if (index) expect(current.VersionId).toBe(seeded.VersionId);
          }
          if (!index) await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
        });
      }
    } finally {
      await Promise.all([directPage.close(), proxyPage.close()]);
    }
  } catch (error) {
    testFailure = error;
  } finally {
    if (created) {
      await test.step(`Clean up disposable bucket ${bucket}`, async () => {
        await cleanObjects(client, bucket).catch((error) => cleanupFailures.push(error));
        // A nonempty bucket cannot be removed here. Never use a recursive or force delete.
        await page.goto(bucketList.href);
        await expect(projectButton(page)).toHaveAttribute("aria-label", `Project: ${project}`);
        await page.getByRole("button", { name: `Delete bucket ${bucket}`, exact: true }).click();
        const dialog = page.getByRole("dialog", { name: "Delete bucket?" });
        await expect(dialog.getByText(bucket, { exact: true })).toBeVisible();
        await dialog.getByRole("button", { name: "Delete bucket", exact: true }).click();
        await expect(dialog).toBeHidden();
        await expect(bucketLink).toHaveCount(0);
      }).catch((error) => cleanupFailures.push(error));
    }
    client.destroy();
  }
  if (cleanupFailures.length) {
    throw new AggregateError(testFailure ? [testFailure, ...cleanupFailures] : cleanupFailures,
      `Could not confirm all cleanup for ${bucket}`);
  }
  if (testFailure) throw testFailure;
});
