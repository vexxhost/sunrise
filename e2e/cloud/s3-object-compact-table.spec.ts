import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

async function openBucket(page: Page) {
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
  await page.goto("/object-storage");
  await expect(
    page.getByRole("heading", {
      name: "Object Storage",
      exact: true,
    }),
  ).toBeVisible();
  const bucketList = page.getByRole("link", { name: /Buckets/ }).first();
  test.skip(
    !(await bucketList.isVisible()),
    "S3 is unavailable in this project",
  );
  await bucketList.click();
  const buckets = page.getByRole("table", { name: "buckets", exact: true });
  const bucketName = process.env.SUNRISE_E2E_CLOUD_OBJECT_BUCKET;
  const bucket = bucketName
    ? buckets.getByRole("link", { name: bucketName, exact: true })
    : buckets.locator('tbody a[href^="/object-storage/buckets/"]').first();
  await expect(buckets).toBeVisible();
  test.skip(!bucketName && !(await bucket.isVisible()), "No listable buckets");
  await bucket.click();
}

async function expectCompactFit(table: Locator) {
  await expect(table).toHaveAttribute("data-layout", "compact");
  await expect
    .poll(() =>
      table.evaluate((element) => {
        const scroller = element.parentElement!;
        return Math.max(
          scroller.scrollWidth - scroller.clientWidth,
          document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        );
      }),
    )
    .toBe(0);
}

test("compact Objects keeps navigation, details, selection and upload queue in reach", async ({
  page,
}) => {
  await openBucket(page);
  const objects = page.getByRole("table", { name: "objects", exact: true });
  await expect(objects).toBeVisible();
  for (const width of [320, 390, 720]) {
    await page.setViewportSize({ width, height: 900 });
    await expectCompactFit(objects);
  }
  await page.setViewportSize({ width: 320, height: 900 });
  const folderName = page.getByRole("textbox", { name: "Folder name" });
  const createFolder = page.getByRole("button", {
    name: "Create",
    exact: true,
  });
  await expect(createFolder).toBeVisible();
  const fieldBox = (await folderName.boundingBox())!;
  const createBox = (await createFolder.boundingBox())!;
  expect(createBox.x).toBeGreaterThan(fieldBox.x + fieldBox.width);
  expect(createBox.y).toBeLessThan(fieldBox.y + fieldBox.height);

  const objectLinks = objects.locator(
    'tbody a[href*="/object/"], tbody a[href*="/object?key="]',
  );
  const folderLinks = objects.locator('tbody a[href*="?prefix="]');
  const empty = objects.getByText("No objects found.", { exact: true });
  const entries = objectLinks.first().or(folderLinks.first()).or(empty).first();
  const loading = objects.getByText("Loading objects", { exact: true });
  await expect(loading).toBeHidden();
  await expect(entries).toBeVisible();
  for (
    let depth = 0;
    depth < 3 && !(await objectLinks.first().isVisible());
    depth++
  ) {
    const folder = folderLinks.first();
    if (!(await folder.isVisible())) break;
    const href = (await folder.getAttribute("href"))!;
    const prefix = new URL(href, page.url()).searchParams.get("prefix");
    const heading = page.getByRole("navigation", { name: "Bucket path" });
    await folder.click();
    await expect
      .poll(() => new URL(page.url()).searchParams.get("prefix"))
      .toBe(prefix);
    await expect(heading.getByRole("link").last()).toHaveAttribute(
      "href",
      `${new URL(page.url()).pathname}?prefix=${encodeURIComponent(prefix!)}`,
    );
    await expect(loading).toBeHidden();
    await expect(entries).toBeVisible();
  }
  const object = objectLinks.first();
  test.skip(
    !(await object.isVisible()),
    "An object in the first few prefixes is required",
  );

  const name = (await object.textContent())!;
  const href = (await object.getAttribute("href"))!;
  const disclosure = objects.getByRole("button", {
    name: `Details for ${name}`,
    exact: true,
  });
  const row = objects.getByRole("row").filter({
    has: page.getByRole("button", { name: `Details for ${name}`, exact: true }),
  });
  const selection = row.getByRole("checkbox", { name: "Select row" });
  await selection.press("Space");
  await expect(selection).toBeChecked();
  await disclosure.press("Enter");
  const details = objects.locator(
    `[id="${await disclosure.getAttribute("aria-controls")}"]`,
  );
  await expect(
    details.getByRole("link", { name, exact: true }),
  ).toHaveAttribute("href", href);
  await expect(
    details.getByText("Last Modified", { exact: true }),
  ).toBeVisible();
  await expect(
    details
      .getByRole("button", { name: "Download", exact: true })
      .or(details.getByRole("link", { name: "Download", exact: true })),
  ).toBeVisible();
  const remove = details.getByRole("button", { name: "Remove", exact: true });
  await remove.press("Enter");
  const confirmation = page.getByRole("dialog", { name: "Remove item?" });
  await confirmation
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await expect(confirmation).toBeHidden();
  await expect(remove).toBeFocused();
  await expectCompactFit(objects);

  const actions = page.getByRole("button", { name: "Actions", exact: true });
  await actions.press("Enter");
  await page
    .getByRole("menuitem", { name: "Remove selected", exact: true })
    .press("Enter");
  await expect(confirmation).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(confirmation).toBeHidden();
  await expect(actions).toBeFocused();
  await expect(selection).toBeChecked();
  await actions.click();
  const downloadSelected = page.getByRole("menuitem", {
    name: "Download selected",
    exact: true,
  });
  await expect(downloadSelected).toBeEnabled();
  if (!new URL(page.url()).pathname.endsWith("/direct")) {
    await expect(downloadSelected).toHaveAccessibleDescription(
      /64 MiB total and 1,000 files\. For a larger file, use Download on its row\./,
    );
    const bucketUrl = page.url();
    const zipPath = new URL(bucketUrl).pathname + "/download-selected";
    let submissions = 0;
    await page.route(
      (url) => url.pathname === zipPath,
      async (route) => {
        expect(route.request().method()).toBe("POST");
        submissions++;
        const id = new URL(route.request().url()).searchParams.get("downloadId");
        expect(id).toMatch(/^[a-f0-9-]{36}$/);
        await route.fulfill({
          status: 413,
          body: "Synthetic rejected archive",
          headers: {
            "content-type": "text/plain",
            "set-cookie": `sunrise-zip-${id}=too-large; Path=/object-storage/buckets; SameSite=Strict; Max-Age=180`,
          },
        });
      },
    );
    await downloadSelected.press("Enter");
    const rejection = page.getByRole("alert").filter({ hasText: "ZIP download unavailable" });
    await expect(rejection).toContainText("For a larger file, use Download on its row.");
    await expect(page).toHaveURL(bucketUrl);
    await expect(selection).toBeChecked();
    expect(submissions).toBe(1);
    await page.getByRole("button", { name: "Dismiss ZIP message" }).click();
    await expect(rejection).toHaveCount(0);
    await actions.press("Enter");
  }
  await page
    .getByRole("menuitem", { name: "Calculate size", exact: true })
    .click();
  await expect(page.getByText(/bytes across 1 object/)).toBeVisible();

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(
    objects
      .getByRole("row")
      .filter({
        has: page.getByRole("link", { name, exact: true }),
      })
      .getByRole("checkbox", { name: "Select row" }),
  ).toBeChecked();
  await expect(
    objects.getByRole("columnheader", { name: "Last Modified" }),
  ).toBeVisible();

  await page.setViewportSize({ width: 320, height: 900 });
  await page
    .locator('input[type="file"]:not([webkitdirectory])')
    .setInputFiles({
      name: "compact-object-queue.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("read-only queue preview"),
    });
  await page.getByRole("button", { name: "Review selected uploads" }).click();
  const queueTitle = page.getByText("Upload queue", { exact: true });
  await expect(queueTitle).toBeVisible();
  await expect
    .poll(() =>
      queueTitle.evaluate((title) => {
        const box = title.closest('[role="dialog"]')!.getBoundingClientRect();
        return Math.max(0, -box.left, box.right - window.innerWidth);
      }),
    )
    .toBeLessThan(1);
  await page.getByRole("button", { name: "Clear all", exact: true }).click();
  await expect(queueTitle).toBeHidden();
});
