import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const PREFIX = "sunrise-object-pagination-fixture/";
const NEXT = "page-2/+ opaque=";
const LAST = "page-3/+ opaque=";

function objectXml(key: string) {
  return `<Contents><Key>${key}</Key><Size>42</Size></Contents>`;
}

async function selectBucketProject(page: Page) {
  const project = process.env.SUNRISE_E2E_CLOUD_BUCKET_PROJECT;
  if (project) {
    const trigger = page.getByRole("button", { name: /^Project: / });
    if ((await trigger.getAttribute("aria-label")) !== `Project: ${project}`) {
      await trigger.click();
      await page
        .getByRole("menuitemradio", { name: project, exact: true })
        .click();
      await expect(trigger).toHaveAttribute(
        "aria-label",
        `Project: ${project}`,
      );
    }
  }
}

test("direct S3 pages recover the current folder and keep opaque tokens and selections scoped to it", async ({
  page,
}) => {
  const bucket = process.env.SUNRISE_E2E_CLOUD_OBJECT_BUCKET;
  test.skip(
    !bucket,
    "Set SUNRISE_E2E_CLOUD_OBJECT_BUCKET to an accessible test bucket",
  );
  await selectBucketProject(page);

  const requests: { prefix: string; token: string | null }[] = [];
  let repeatToken = false;
  let pageTwoFailure: "denied" | "unavailable" | null = null;
  await page.route(
    (url) =>
      url.searchParams.get("list-type") === "2" &&
      !!url.searchParams.get("prefix")?.startsWith(PREFIX),
    async (route) => {
      const { searchParams } = new URL(route.request().url());
      const prefix = searchParams.get("prefix")!;
      const token = searchParams.get("continuation-token");
      requests.push({ prefix, token });
      expect(searchParams.get("delimiter")).toBe("/");
      expect(searchParams.get("max-keys")).toBe("50");
      const headers = { "access-control-allow-origin": "*" };
      if (token === NEXT && pageTwoFailure) {
        const denied = pageTwoFailure === "denied";
        await route.fulfill({
          headers,
          contentType: "application/xml",
          status: denied ? 403 : 500,
          body: `<Error><Code>${denied ? "AccessDenied" : "InternalError"}</Code></Error>`,
        });
        return;
      }
      const nested = prefix !== PREFIX;
      const next = nested
        ? ""
        : token === LAST
          ? repeatToken
            ? NEXT
            : ""
          : token === NEXT
            ? LAST
            : NEXT;
      const entries =
        token === NEXT
          ? objectXml(prefix) // Only the marker; the user can still continue.
          : nested
            ? objectXml(`${prefix}nested.txt`)
            : token === LAST
              ? objectXml(`${prefix}last.txt`)
              : objectXml(`${prefix}first.txt`) +
                `<CommonPrefixes><Prefix>${PREFIX}nested/</Prefix></CommonPrefixes>`;
      await route.fulfill({
        headers,
        contentType: "application/xml",
        body: `<ListBucketResult><IsTruncated>${Boolean(next)}</IsTruncated>${entries}${next ? `<NextContinuationToken>${next}</NextContinuationToken>` : ""}</ListBucketResult>`,
      });
    },
  );

  const directPath = `/object-storage/buckets/${encodeURIComponent(bucket!)}/direct`;
  let interrupted = false;
  await page.route(
    (url) => url.pathname === directPath,
    async (route) => {
      const request = route.request();
      if (
        !interrupted &&
        request.method() === "POST" &&
        request.headers()["next-action"]
      ) {
        interrupted = true;
        await route.abort();
      } else {
        await route.fallback();
      }
    },
  );
  await page.setViewportSize({ width: 320, height: 900 });
  const folderUrl = `${directPath}?prefix=${encodeURIComponent(PREFIX)}`;
  await page.goto(folderUrl);
  const currentUrl = page.url();
  const path = page.getByRole("navigation", { name: "Bucket path" });
  const retry = page.getByRole("button", { name: "Retry connection" });
  await expect(
    page.getByText("Direct browser unavailable", { exact: true }),
  ).toBeVisible();
  await expect(path.getByRole("link", { name: PREFIX.slice(0, -1) })).toBeVisible();
  await expect(page.getByRole("button", { name: "Upload", exact: true })).toHaveCount(0);
  expect(requests).toEqual([]);
  await retry.press("Enter");
  await expect(page).toHaveURL(currentUrl);
  await expect(page.getByRole("group", { name: "Object location" })).toBeFocused();
  const objects = page.getByRole("table", { name: "objects", exact: true });
  const first = objects.getByRole("link", { name: "first.txt", exact: true });
  const previous = page.getByRole("button", { name: "Previous object page" });
  const next = page.getByRole("button", { name: "Next object page" });
  const actions = page.getByRole("button", { name: "Actions", exact: true });
  const pageNumber = page
    .getByRole("navigation", { name: "Object pages" })
    .locator('[aria-live="polite"]');

  await expect(first).toBeVisible();
  await expect(previous).toBeDisabled();
  await expect(pageNumber).toHaveText("Page 1");
  await expect(
    page.getByRole("combobox", { name: "Filter page", exact: true }),
  ).toBeVisible();
  await objects
    .getByRole("checkbox", { name: "Select all rows on this page", exact: true })
    .press("Space");
  await expect(actions).toBeEnabled();
  await next.click();
  await expect(pageNumber).toHaveText("Page 2");
  await expect(
    objects.getByText("No objects found.", { exact: true }),
  ).toBeVisible();
  await expect(actions).toBeDisabled();
  await next.click();
  await expect(
    objects.getByRole("link", { name: "last.txt", exact: true }),
  ).toBeVisible();
  await expect(pageNumber).toHaveText("Page 3");
  await expect(next).toBeDisabled();
  await expect(actions).toBeDisabled();
  expect(new URL(page.url()).searchParams.get("continuation-token")).toBeNull();
  expect(requests.slice(0, 3)).toEqual([
    { prefix: PREFIX, token: null },
    { prefix: PREFIX, token: NEXT },
    { prefix: PREFIX, token: LAST },
  ]);

  repeatToken = true;
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(
    page.getByText(/did not return a usable continuation token/),
  ).toBeVisible();
  await expect(next).toBeDisabled();
  await expect(previous).toBeEnabled();

  await previous.click();
  await expect(pageNumber).toHaveText("Page 2");
  await previous.click();
  await expect(first).toBeVisible();
  await expect(actions).toBeDisabled();
  await expect(
    objects.getByRole("checkbox", { name: "Select row", checked: true }),
  ).toHaveCount(0);

  await page
    .getByRole("combobox", { name: "Filter page", exact: true })
    .click();
  await page.getByRole("option", { name: "Name", exact: true }).click();
  await page.getByRole("option", { name: "Equals", exact: true }).click();
  await page.getByPlaceholder("Type value...").fill("first.txt");
  await page.getByRole("option", { name: "first.txt", exact: true }).click();
  await expect(first).toBeVisible();
  await expect(
    objects.getByRole("link", { name: "nested/", exact: true }),
  ).toBeHidden();
  await next.click();
  await expect(pageNumber).toHaveText("Page 2");
  const refresh = page.getByRole("button", { name: "Refresh", exact: true });
  for (const [failure, title] of [
    ["denied", "Object listing denied"],
    ["unavailable", "Object list unavailable"],
  ] as const) {
    pageTwoFailure = failure;
    await refresh.click();
    await expect(objects.getByText(title, { exact: true })).toBeVisible();
    await expect(
      objects.getByText("No objects found.", { exact: true }),
    ).toHaveCount(0);
    await expect(pageNumber).toHaveText("Page 2");
    await expect(previous).toBeEnabled();
    await expect(next).toBeDisabled();
    await expect(
      page.getByRole("button", { name: "Clear filters", exact: true }),
    ).toBeVisible();
    expect(requests.at(-1)).toEqual({ prefix: PREFIX, token: NEXT });
  }
  pageTwoFailure = null;
  await refresh.click();
  await expect(
    objects.getByText("No rows on this page match the filters."),
  ).toBeVisible();
  await expect(next).toBeEnabled();
  await page
    .getByRole("button", { name: "Clear filters", exact: true })
    .click();
  await previous.click();
  await expect(first).toBeVisible();

  await objects.getByRole("link", { name: "nested/", exact: true }).click();
  await expect(
    objects.getByRole("link", { name: "nested.txt", exact: true }),
  ).toBeVisible();
  await expect(pageNumber).toHaveText("Page 1");
  await expect(previous).toBeDisabled();
  await expect(next).toBeDisabled();
  expect(requests.at(-1)).toEqual({ prefix: `${PREFIX}nested/`, token: null });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBe(320);
});

test("direct S3 metadata retries the exact key without leaving a denied or failed object", async ({
  page,
}) => {
  const bucket = process.env.SUNRISE_E2E_CLOUD_OBJECT_BUCKET;
  test.skip(
    !bucket,
    "Set SUNRISE_E2E_CLOUD_OBJECT_BUCKET to an accessible test bucket",
  );
  await selectBucketProject(page);
  const name = "fixture %2F and 10% #1.txt";
  const key = PREFIX + name;
  const encoded = key.split("/").map(encodeURIComponent).join("/");
  let status = 403;
  const reads: string[] = [];
  await page.route(
    (url) => url.pathname.endsWith("/" + encoded),
    async (route) => {
      if (route.request().method() !== "HEAD") {
        await route.fallback();
        return;
      }
      reads.push(new URL(route.request().url()).pathname);
      await route.fulfill({
        status,
        headers: {
          "access-control-allow-origin": "*",
          "content-type": "text/plain",
        },
      });
    },
  );
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto(
    `/object-storage/buckets/${encodeURIComponent(bucket!)}/direct/object/${encoded}`,
  );
  const objectUrl = page.url();
  const metadata = page.getByRole("region", { name: "Object metadata" });
  const retry = metadata.getByRole("button", { name: "Retry metadata" });
  const refresh = metadata.getByRole("button", { name: "Refresh metadata" });
  const contents = metadata.getByText("text/plain", { exact: true });

  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  await expect(metadata.getByText("Object metadata access denied")).toBeVisible();
  await expect(contents).toHaveCount(0);
  status = 200;
  await retry.press("Enter");
  await expect(contents).toBeVisible();
  status = 500;
  await refresh.click();
  await expect(metadata.getByText("Object metadata unavailable")).toBeVisible();
  await expect(contents).toHaveCount(0);
  await expect(page).toHaveURL(objectUrl);
  status = 200;
  await retry.click();
  await expect(contents).toBeVisible();
  expect(reads.length).toBeGreaterThanOrEqual(4);
  expect(new Set(reads).size).toBe(1);
});
