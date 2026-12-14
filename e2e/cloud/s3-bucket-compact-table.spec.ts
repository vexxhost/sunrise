import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

async function openBuckets(page: Page) {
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
    page.getByRole("heading", { name: "Object Storage", exact: true }),
  ).toBeVisible();
  const link = page.getByRole("link", { name: /Buckets/ }).first();
  test.skip(
    !(await link.isVisible()),
    "S3 buckets are unavailable in this project",
  );
  await link.click();
  await expect(
    page.getByRole("heading", { name: "Buckets", exact: true }),
  ).toBeVisible();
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

test("bucket creation can be canceled by keyboard from the list and a deep link", async ({
  page,
}) => {
  await openBuckets(page);
  await page.setViewportSize({ width: 320, height: 900 });
  const launch = page.getByRole("button", { name: "Create bucket", exact: true });
  const dialog = page.getByRole("dialog", { name: "Create bucket", exact: true });
  await launch.press("Enter");
  await expect(dialog.getByRole("textbox", { name: "Bucket name" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(launch).toBeFocused();

  await page.goto("/object-storage/buckets?create=bucket");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).press("Enter");
  await expect(page).toHaveURL(/\/object-storage\/buckets$/);
  await expect(dialog).toBeHidden();
  await expect(launch).toBeFocused();
});

test("compact Buckets preserves sorting, filters, navigation, and access to delete confirmation", async ({
  page,
}) => {
  await openBuckets(page);
  await page.setViewportSize({ width: 320, height: 900 });
  const table = page.getByRole("table", { name: "buckets", exact: true });
  await expectCompactFit(table);
  const first = table
    .locator('tbody a[href^="/object-storage/buckets/"]')
    .first();
  const empty = table.getByText("No buckets found.", { exact: true });
  await expect(first.or(empty)).toBeVisible();
  test.skip(
    await empty.isVisible(),
    "At least one listable bucket is required",
  );

  const name = (await first.textContent())!;
  const href = (await first.getAttribute("href"))!;
  const age = table.getByRole("columnheader", { name: "Age", exact: true });
  await expect(age).toBeVisible();
  await expect(
    table.getByRole("columnheader", { name: "Actions", exact: true }),
  ).toHaveCount(0);
  const disclosure = table.getByRole("button", {
    name: `Details for ${name}`,
    exact: true,
  });
  await disclosure.press("Enter");
  await expect(disclosure).toHaveAttribute("aria-expanded", "true");
  const details = table.locator(
    `[id="${await disclosure.getAttribute("aria-controls")}"]`,
  );
  await expect(
    details.getByRole("link", { name, exact: true }),
  ).toHaveAttribute("href", href);

  const remove = table.getByRole("button", {
    name: `Delete bucket ${name}`,
    exact: true,
  });
  await remove.press("Enter");
  const confirmation = page.getByRole("dialog", { name: "Delete bucket?" });
  await expect(confirmation.getByText(name, { exact: true })).toBeVisible();
  await confirmation
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await expect(confirmation).toBeHidden();
  await expect(remove).toBeFocused();
  for (const width of [320, 390, 720]) {
    await page.setViewportSize({ width, height: 900 });
    await expectCompactFit(table);
  }
  await disclosure.press("Space");
  await expect(disclosure).toBeFocused();
  await expect(details).toBeHidden();

  await page.getByRole("combobox", { name: "Filter", exact: true }).click();
  await page.getByRole("option", { name: "Name", exact: true }).click();
  await page.getByRole("option", { name: "Equals", exact: true }).click();
  await page.getByPlaceholder("Type value...").fill(name);
  await page.getByRole("option", { name, exact: true }).click();
  await expect(table.locator("tbody tr:visible")).toHaveCount(1);
  await age.getByRole("button").press("Enter");
  await expect(age).toHaveAttribute("aria-sort", "ascending");

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(
    table.getByRole("columnheader", { name: "Actions", exact: true }),
  ).toBeVisible();
  await expect(age).toHaveAttribute("aria-sort", "ascending");
  await expect(table.locator("tbody tr:visible")).toHaveCount(1);
  await expect(remove).toBeVisible();

  await page.setViewportSize({ width: 320, height: 900 });
  const bucketPath = new URL(href, page.url()).pathname;
  await page
    .getByRole("textbox", { name: "Open bucket by name", exact: true })
    .fill(name);
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect
    .poll(() =>
      [bucketPath, `${bucketPath}/direct`].includes(
        new URL(page.url()).pathname,
      ),
    )
    .toBe(true);

  const settings = page.getByRole("button", { name: "Bucket settings", exact: true });
  await settings.press("Enter");
  const settingsDialog = page.getByRole("dialog", { name: "Bucket settings" });
  await expect(settingsDialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(settingsDialog).toBeHidden();
  await expect(settings).toBeFocused();
});
