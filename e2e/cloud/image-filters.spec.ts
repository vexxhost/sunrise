import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

test.use({ cloudReturnTo: "/compute/images" });

test.beforeEach(async ({ page }) => {
  const project = process.env.SUNRISE_E2E_CLOUD_IMAGE_PROJECT;
  if (!project) return;

  const trigger = page.getByRole("button", { name: /^Project: / });
  if ((await trigger.getAttribute("aria-label")) !== `Project: ${project}`) {
    await trigger.click();
    await page
      .getByRole("menuitemradio", { name: project, exact: true })
      .click();
    await expect(trigger).toHaveAttribute("aria-label", `Project: ${project}`);
  }
});

async function addImageFilter(page: Page, field: string, value: string) {
  await page.getByRole("combobox", { name: "Filter", exact: true }).click();
  await page.getByRole("option", { name: field, exact: true }).click();
  await page.getByRole("option", { name: "Equals", exact: true }).click();
  await page.getByPlaceholder("Type value...").fill(value);
  await page
    .getByRole("option", { name: value, exact: true })
    .or(page.getByRole("option", { name: `Use "${value}"`, exact: true }))
    .click();
}

test("an image field filter restores the matching row on reload and browser history", async ({
  page,
}) => {
  const table = page.getByRole("table", { name: "images", exact: true });
  const images = table.locator('tbody a[href^="/compute/images/"]');
  const empty = table.getByText("No images found.", { exact: true });
  await expect(images.first().or(empty)).toBeVisible();
  test.skip(
    await empty.isVisible(),
    "A project with a visible image is required",
  );

  const href = (await images.first().getAttribute("href"))!;
  const id = decodeURIComponent(href.split("/").at(-1)!);
  const matchingRow = table.getByRole("row").filter({
    has: page.locator(`a[href="${href}"]`),
  });
  const chip = page.getByRole("button", {
    name: `Remove filter: ID Equals "${id}"`,
    exact: true,
  });
  await addImageFilter(page, "ID", id);
  await expect(chip).toBeVisible();
  expect(new URL(page.url()).searchParams.get("fieldFilter")).toBe(
    JSON.stringify(["id", "equals", id]),
  );
  await expect(matchingRow).toBeVisible();
  await expect(table.locator("tbody tr:visible")).toHaveCount(1);

  await page.reload();
  await expect(chip).toBeVisible();
  await expect(matchingRow).toBeVisible();
  await chip.press("Enter");
  await expect(chip).toHaveCount(0);
  await expect(
    page.getByRole("combobox", { name: "Filter", exact: true }),
  ).toBeFocused();
  await page.goBack();
  await expect(chip).toBeVisible();
  await expect(matchingRow).toBeVisible();
  await page.goForward();
  await expect(chip).toHaveCount(0);
});

test("image field filters, ownership, and catalog tags can be changed independently", async ({
  page,
}) => {
  const tag = `sunrise-qa-${randomUUID()}`;
  const name = `missing-${randomUUID()}`;
  const ownership = page.getByRole("button", {
    name: "Owned by this project",
    exact: true,
  });
  const tags = page.getByRole("button", { name: /^Tag filter/ });
  const chip = page.getByRole("button", {
    name: `Remove filter: Name Equals "${name}"`,
    exact: true,
  });
  const table = page.getByRole("table", { name: "images", exact: true });
  const params = () => new URL(page.url()).searchParams;

  await page.goto(
    `/compute/images?${new URLSearchParams({ ownership: "project", tag })}`,
  );
  await expect(ownership).toHaveAttribute("aria-pressed", "true");
  await expect(tags).toHaveAttribute("aria-label", "Tag filter, 1 active");
  await expect(
    table.getByText("No images found.", { exact: true }),
  ).toBeVisible();

  await addImageFilter(page, "Name", name);
  await expect(chip).toBeVisible();
  await expect(
    table.getByText("No loaded rows match the filters.", { exact: true }),
  ).toBeVisible();
  await page.setViewportSize({ width: 320, height: 900 });
  const emptyBounds = await table
    .getByText("No loaded rows match the filters.", { exact: true })
    .boundingBox();
  expect(emptyBounds!.x).toBeGreaterThanOrEqual(0);
  expect(emptyBounds!.x + emptyBounds!.width).toBeLessThanOrEqual(320);
  await page.setViewportSize({ width: 1440, height: 900 });
  expect(params().get("ownership")).toBe("project");
  expect(params().getAll("tag")).toEqual([tag]);

  await ownership.click();
  await expect(ownership).toHaveAttribute("aria-pressed", "false");
  await expect(chip).toBeVisible();
  expect(params().getAll("tag")).toEqual([tag]);
  await tags.click();
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(tags).toHaveAttribute("aria-label", "Tag filter");
  await expect(chip).toBeVisible();

  await ownership.click();
  await expect(ownership).toHaveAttribute("aria-pressed", "true");
  await tags.click();
  await page.getByLabel("Tag", { exact: true }).fill(tag);
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(tags).toHaveAttribute("aria-label", "Tag filter, 1 active");
  await expect(chip).toBeVisible();

  await page.reload();
  await expect(ownership).toHaveAttribute("aria-pressed", "true");
  await expect(tags).toHaveAttribute("aria-label", "Tag filter, 1 active");
  await expect(chip).toBeVisible();
  await page
    .getByRole("button", { name: "Clear filters", exact: true })
    .click();
  await expect(chip).toHaveCount(0);
  await expect(
    table.getByText("No images found.", { exact: true }),
  ).toBeVisible();
  expect(params().get("ownership")).toBe("project");
  expect(params().getAll("tag")).toEqual([tag]);
});

test("compact Images keeps row details, selection, and sorting on the same table state", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const table = page.getByRole("table", { name: "images", exact: true });
  const names = table.locator('tbody a[href^="/compute/images/"]');
  const empty = table.getByText("No images found.", { exact: true });
  await expect(names.first().or(empty)).toBeVisible();
  test.skip(
    await empty.isVisible(),
    "A project with a visible image is required",
  );

  const href = (await names.first().getAttribute("href"))!;
  const imageId = decodeURIComponent(href.split("/").at(-1)!);
  const row = table
    .getByRole("row")
    .filter({ has: page.locator(`a[href="${href}"]`) })
    .filter({ has: page.getByRole("checkbox", { name: "Select row" }) });
  const status = table.getByRole("columnheader", {
    name: "Status",
    exact: true,
  });
  await expect(table).toHaveAttribute("data-layout", "compact");
  await expect(
    table.getByRole("columnheader", { name: "Name", exact: true }),
  ).toBeVisible();
  await expect(
    table.getByRole("columnheader", { name: "Visibility", exact: true }),
  ).toHaveCount(0);

  const disclosure = row.getByRole("button", { name: /^Details for / });
  await disclosure.press("Enter");
  await expect(disclosure).toHaveAttribute("aria-expanded", "true");
  const detailsId = await disclosure.getAttribute("aria-controls");
  const details = table.locator(`[id="${detailsId}"]`);
  await expect(details.getByText("Name", { exact: true })).toBeVisible();
  await expect(details.locator(`a[href="${href}"]`).first()).toBeVisible();
  await expect(details.getByText("Visibility", { exact: true })).toBeVisible();
  await expect(
    details.getByRole("button", { name: "Copy ID", exact: true }),
  ).toBeVisible();
  await expect(
    details.getByRole("link", { name: imageId, exact: true }),
  ).toHaveAttribute("href", href);

  for (const width of [320, 390, 720]) {
    await page.setViewportSize({ width, height: 900 });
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

  await disclosure.press("Space");
  await expect(disclosure).toBeFocused();
  await expect(details).toBeHidden();
  const selected = row.getByRole("checkbox", { name: "Select row" });
  await selected.press("Space");
  await expect(selected).toBeChecked();
  const actions = page.getByRole("button", { name: "Actions", exact: true });
  await actions.press("Enter");
  const edit = page.getByRole("menuitem", { name: "Edit", exact: true });
  const remove = page.getByRole("menuitem", { name: "Delete", exact: true });
  await expect(edit).toBeVisible();
  const editDisabled = await edit.isDisabled();
  const deleteDisabled = await remove.isDisabled();
  await page.keyboard.press("Escape");
  await addImageFilter(page, "ID", imageId);
  await expect(table.locator("tbody tr:visible")).toHaveCount(1);
  await expect(selected).toBeChecked();
  await status.getByRole("button").press("Enter");
  await expect(status).toHaveAttribute("aria-sort", "ascending");
  await expect(table.locator("tbody tr:visible")).toHaveCount(1);

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(
    table.getByRole("columnheader", { name: "Visibility", exact: true }),
  ).toBeVisible();
  await expect(status).toHaveAttribute("aria-sort", "ascending");
  await expect(row.getByRole("checkbox", { name: "Select row" })).toBeChecked();
  await actions.press("Enter");
  await expect(edit).toBeVisible();
  expect(await edit.isDisabled()).toBe(editDisabled);
  expect(await remove.isDisabled()).toBe(deleteDisabled);
  await page.keyboard.press("Escape");
});
