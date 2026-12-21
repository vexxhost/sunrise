import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readFile, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { promisify } from "node:util";
import type { Download, Page, Route } from "@playwright/test";
import {
  S3_MULTIPART_THRESHOLD_BYTES,
  S3_PROXY_MULTIPART_THRESHOLD_BYTES,
  s3MultipartPartSize,
} from "../../lib/s3/multipart-policy";
import { expect, test } from "./fixtures";

type Mode = "direct" | "proxy";
const runCommand = promisify(execFile);
const PREFIX = "QA reports + exports/nested/";
const FILES = [
  { name: "transfer-a.txt", body: "Sunrise transfer check A\n" },
  { name: "transfer-b.txt", body: "Sunrise transfer check B\n" },
];
const MULTIPART_NAME = "resume-check.bin";
const TEST_NAMES = new Set([...FILES.map((file) => file.name), MULTIPART_NAME]);
const ENABLED = (process.env.SUNRISE_E2E_CLOUD_MUTATIONS ?? "")
  .split(",")
  .some((value) => value.trim() === "s3-multipart");

function objectTable(page: Page) {
  return page.getByRole("table", { name: "objects", exact: true });
}

function objectLink(page: Page, name: string) {
  return objectTable(page).getByRole("link", { name, exact: true }).first();
}

async function selectProject(page: Page, project: string) {
  const trigger = page.getByRole("button", { name: /^Project: / });
  if ((await trigger.getAttribute("aria-label")) === `Project: ${project}`)
    return;
  await trigger.click();
  await page.getByRole("menuitemradio", { name: project, exact: true }).click();
  await expect(trigger).toHaveAttribute("aria-label", `Project: ${project}`);
}

async function downloadFile(
  page: Page,
  click: () => Promise<void>,
): Promise<Download> {
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 30_000 }),
    click(),
  ]);
  expect(await download.failure()).toBeNull();
  return download;
}

async function downloadRow(page: Page, mode: Mode, name: string) {
  const objects = objectTable(page);
  const toggle = objects.getByRole("button", {
    name: `Details for ${name}`,
    exact: true,
  });
  if ((await toggle.getAttribute("aria-expanded")) !== "true")
    await toggle.click();
  const details = objects.locator(
    `[id="${await toggle.getAttribute("aria-controls")}"]`,
  );
  return downloadFile(page, () =>
    details
      .getByRole(mode === "direct" ? "button" : "link", {
        name: "Download",
        exact: true,
      })
      .click(),
  );
}

async function uploadSmallFiles(page: Page, mode: Mode, bucket: string) {
  await page
    .locator('input[type="file"][multiple]:not([webkitdirectory])')
    .setInputFiles(
      FILES.map(({ name, body }) => ({
        name,
        mimeType: "text/plain",
        buffer: Buffer.from(body),
      })),
    );
  await page.getByRole("button", { name: "Upload", exact: true }).click();
  for (const { name } of FILES)
    await expect(objectLink(page, name)).toBeVisible();
  const first = await downloadRow(page, mode, FILES[0].name);
  expect(first.suggestedFilename()).toBe(FILES[0].name);
  expect(await readFile(await first.path(), "utf8")).toBe(FILES[0].body);

  await objectTable(page)
    .getByRole("checkbox", { name: "Select all rows on this page", exact: true })
    .press("Space");
  await page.getByRole("button", { name: "Actions", exact: true }).click();
  const downloadSelected = page.getByRole("menuitem", {
    name: "Download selected",
    exact: true,
  });
  if (mode === "direct") {
    await downloadSelected.click();
    const dialog = page.getByRole("dialog", {
      name: "Download selected objects",
    });
    await expect(
      dialog.getByRole("link", { name: "Download", exact: true }),
    ).toHaveCount(FILES.length);
    const downloadAll = dialog.getByRole("button", {
      name: "Download all",
      exact: true,
    });
    await expect(downloadAll).toBeEnabled();
    for (const { name, body } of FILES) {
      const item = dialog
        .getByText(`${PREFIX}${name}`, { exact: true })
        .locator("..");
      const download = await downloadFile(page, () =>
        item.getByRole("link", { name: "Download", exact: true }).click(),
      );
      expect(download.suggestedFilename()).toBe(name);
      expect(await readFile(await download.path(), "utf8")).toBe(body);
    }
    const individualLinks = dialog.getByRole("link", {
      name: "Download again",
      exact: true,
    });
    const signedLinks = await individualLinks.evaluateAll((links) =>
      links.map((link) => (link as HTMLAnchorElement).href),
    );
    const matchesBatch = (url: URL) => signedLinks.includes(url.href);
    const requested = new Set<string>();
    await page.route(matchesBatch, async (route) => {
      requested.add(route.request().url());
      await route.abort();
    });
    await downloadAll.press("Enter");
    await expect.poll(() => requested.size).toBe(FILES.length);
    await page.unroute(matchesBatch);
    await expect(dialog.getByRole("status")).toContainText(
      `Requested ${FILES.length} of ${FILES.length} downloads`,
    );
    await expect(
      dialog.getByRole("button", { name: "All requested", exact: true }),
    ).toBeDisabled();
    await expect(individualLinks).toHaveCount(FILES.length);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  } else {
    const download = await downloadFile(page, () => downloadSelected.click());
    expect(download.suggestedFilename()).toBe(`${bucket}-selected.zip`);
    const path = await download.path();
    const listing = await runCommand("unzip", ["-Z1", path]);
    expect(listing.stdout.trim().split("\n").sort()).toEqual(
      FILES.map(({ name }) => `${PREFIX}${name}`).sort(),
    );
    for (const { name, body } of FILES) {
      const entry = await runCommand("unzip", ["-p", path, `${PREFIX}${name}`]);
      expect(entry.stdout).toBe(body);
    }
  }
}

async function checkpointParts(page: Page, bucket: string, key: string) {
  return page.evaluate(
    ({ bucket, key }) =>
      new Promise<number[] | null>((resolve, reject) => {
        const request = indexedDB.open("sunrise-s3-multipart");
        request.onerror = () =>
          reject(new Error("Cannot read upload checkpoints"));
        request.onsuccess = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains("uploads")) {
            db.close();
            resolve(null);
            return;
          }
          const records = db
            .transaction("uploads", "readonly")
            .objectStore("uploads")
            .getAll();
          records.onerror = () => {
            db.close();
            reject(new Error("Cannot list upload checkpoints"));
          };
          records.onsuccess = () => {
            db.close();
            const checkpoint = records.result.find(
              (record) => record.bucket === bucket && record.key === key,
            );
            resolve(
              checkpoint?.completedParts.map(
                (part: { partNumber: number }) => part.partNumber,
              ) ?? null,
            );
          };
        };
        request.onupgradeneeded = () => {
          // Wait for Sunrise to create its own store on the next poll.
          request.transaction?.abort();
          resolve(null);
        };
      }),
    { bucket, key },
  );
}

async function sha256(path: string) {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest("hex");
}

async function resumeMultipart(
  page: Page,
  mode: Mode,
  bucket: string,
  sourcePath: string,
) {
  const key = `${PREFIX}${MULTIPART_NAME}`;
  const matchPart = (url: URL) =>
    url.searchParams.has("partNumber") &&
    (mode === "proxy"
      ? url.pathname.endsWith(`/buckets/${bucket}/multipart/part`) &&
        url.searchParams.get("key") === key
      : decodeURIComponent(url.pathname).endsWith(`/${key}`));
  const resumedParts: number[] = [];
  let release: () => void = () => {};
  const interrupted = new Promise<void>((resolve) => {
    release = resolve;
  });
  let resuming = false;
  const handlePart = async (route: Route) => {
    const part = Number(
      new URL(route.request().url()).searchParams.get("partNumber"),
    );
    if (resuming) resumedParts.push(part);
    if (resuming || part === 1) {
      await route.continue();
    } else {
      await interrupted;
      await route.abort("aborted").catch(() => undefined);
    }
  };
  await page.route(matchPart, handlePart);
  try {
    await page
      .locator('input[type="file"][multiple]:not([webkitdirectory])')
      .setInputFiles(sourcePath);
    await page.getByRole("button", { name: "Upload", exact: true }).click();
    await expect
      .poll(() => checkpointParts(page, bucket, key), { timeout: 60_000 })
      .toEqual([1]);

    await page.reload({ waitUntil: "domcontentloaded" });
    release();
    await expect(
      page.getByText("Interrupted uploads", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText(key, { exact: true })).toBeVisible();
    resuming = true;
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("button", { name: "Resume", exact: true }).click(),
    ]);
    await chooser.setFiles(sourcePath);
    await expect(objectLink(page, MULTIPART_NAME)).toBeVisible({
      timeout: 180_000,
    });
    await expect(
      page.getByText("Interrupted uploads", { exact: true }),
    ).toBeHidden();
    expect(resumedParts.length).toBeGreaterThan(0);
    expect(resumedParts).not.toContain(1);
    const download = await downloadRow(page, mode, MULTIPART_NAME);
    expect(download.suggestedFilename()).toBe(MULTIPART_NAME);
    expect(await sha256(await download.path())).toBe(await sha256(sourcePath));
  } finally {
    release();
    await page.unroute(matchPart, handlePart);
  }
}

async function cleanBucket(
  page: Page,
  bucketUrl: string,
  bucketListUrl: string,
  bucket: string,
) {
  await page.goto(bucketUrl);
  await expect(objectTable(page)).toBeVisible();
  await expect(
    objectTable(page).getByText("Loading objects", { exact: true }),
  ).toBeHidden();
  // All destructive selections are confined to the new bucket and known keys.
  const names = await objectTable(page)
    .locator("tbody tr:visible a")
    .allTextContents();
  if (names.some((name) => !TEST_NAMES.has(name)))
    throw new Error(`Unexpected fixture contents; left ${bucket} intact`);
  const discard = page.getByRole("button", { name: "Discard", exact: true });
  if (
    (await checkpointParts(page, bucket, `${PREFIX}${MULTIPART_NAME}`)) !== null
  ) {
    await discard.click();
    await expect(discard).toBeHidden();
  }
  if (names.length) {
    await objectTable(page)
      .getByRole("checkbox", { name: "Select all rows on this page", exact: true })
      .press("Space");
    await page.getByRole("button", { name: "Actions", exact: true }).click();
    await page
      .getByRole("menuitem", { name: "Remove selected", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: /^Remove/ });
    for (const name of names)
      await expect(
        dialog.getByText(`${PREFIX}${name}`, { exact: true }),
      ).toBeVisible();
    await dialog.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(
      objectTable(page).getByText("No objects found.", { exact: true }),
    ).toBeVisible();
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(bucketListUrl);
  await page
    .getByRole("button", { name: `Delete bucket ${bucket}`, exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Delete bucket?" });
  await expect(dialog.getByText(bucket, { exact: true })).toBeVisible();
  await dialog
    .getByRole("button", { name: "Delete bucket", exact: true })
    .click();
  await expect(dialog).toBeHidden();
  await expect(
    page
      .getByRole("table", { name: "buckets" })
      .getByRole("link", { name: bucket, exact: true }),
  ).toHaveCount(0);
}

for (const mode of ["direct", "proxy"] as const) {
  test(`S3 ${mode} uploads and downloads nested objects and resumes missing parts`, async ({
    page,
    baseURL,
  }, testInfo) => {
    const project = process.env.SUNRISE_E2E_CLOUD_BUCKET_PROJECT;
    test.skip(
      !ENABLED || !project,
      "Set SUNRISE_E2E_CLOUD_MUTATIONS=s3-multipart and SUNRISE_E2E_CLOUD_BUCKET_PROJECT to a disposable-test project",
    );
    const proxyUrl = process.env.SUNRISE_E2E_CLOUD_S3_PROXY_URL;
    test.skip(
      mode === "proxy" && !proxyUrl,
      "Set SUNRISE_E2E_CLOUD_S3_PROXY_URL to a proxy-mode Sunrise instance",
    );
    test.setTimeout(480_000);

    const origin = new URL(mode === "proxy" ? proxyUrl! : baseURL!);
    expect(origin.hostname).toBe(new URL(baseURL!).hostname);
    await selectProject(page, project!);
    const bucket = `sunrise-e2e-multipart-${randomUUID()}`;
    testInfo.annotations.push({
      type: "disposable bucket",
      description: bucket,
    });
    const bucketListUrl = new URL("/object-storage/buckets", origin).href;
    const bucketUrl = `${bucketListUrl}/${bucket}${mode === "direct" ? "/direct" : ""}?prefix=${encodeURIComponent(PREFIX)}`;
    const sourcePath = testInfo.outputPath(MULTIPART_NAME);
    const size =
      mode === "direct"
        ? S3_MULTIPART_THRESHOLD_BYTES
        : S3_PROXY_MULTIPART_THRESHOLD_BYTES * 2 + 23;
    let created = false;
    let transferError: unknown;
    try {
      await mkdir(dirname(sourcePath), { recursive: true });
      const fixture = await open(sourcePath, "wx");
      try {
        await fixture.truncate(size);
        const partSize = s3MultipartPartSize(size, mode);
        for (let offset = 0; offset < size; offset += partSize) {
          await fixture.write(`part at ${offset}`, offset);
        }
        await fixture.write("end", size - 3);
      } finally {
        await fixture.close();
      }

      await page.goto(bucketListUrl);
      await expect(
        page.getByRole("button", { name: `Project: ${project}`, exact: true }),
      ).toBeVisible();
      await page
        .getByRole("button", { name: "Create bucket", exact: true })
        .click();
      const dialog = page.getByRole("dialog", { name: "Create bucket" });
      await dialog.getByRole("textbox", { name: "Bucket name" }).fill(bucket);
      await dialog
        .getByRole("button", { name: "Create bucket", exact: true })
        .click();
      await expect(dialog).toBeHidden();
      created = true;

      await page.setViewportSize({ width: 320, height: 900 });
      await page.goto(bucketUrl);
      await expect(
        objectTable(page).getByText("No objects found.", { exact: true }),
      ).toBeVisible();
      expect(new URL(page.url()).pathname.endsWith("/direct")).toBe(
        mode === "direct",
      );
      await test.step("Verify single and bulk downloads of nested uploads", () =>
        uploadSmallFiles(page, mode, bucket));
      await test.step("Interrupt, resume, and verify a multipart upload", () =>
        resumeMultipart(page, mode, bucket, sourcePath));
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
        .toBe(320);
    } catch (error) {
      transferError = error;
    } finally {
      const cleanupErrors: unknown[] = [];
      await rm(sourcePath, { force: true }).catch((error) =>
        cleanupErrors.push(error),
      );
      if (created) {
        await test
          .step(`Clean up disposable bucket ${bucket}`, () =>
            cleanBucket(page, bucketUrl, bucketListUrl, bucket),
          )
          .catch((error) => cleanupErrors.push(error));
      }
      if (cleanupErrors.length) {
        throw new AggregateError(
          transferError ? [transferError, ...cleanupErrors] : cleanupErrors,
          `Could not fully clean up the S3 transfer fixture: ${bucket}`,
        );
      }
    }
    if (transferError) throw transferError;
  });
}
