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
  const table = page.getByRole("table");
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
  await expect(table.locator("tbody tr")).toHaveCount(1);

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
  const params = () => new URL(page.url()).searchParams;

  await page.goto(
    `/compute/images?${new URLSearchParams({ ownership: "project", tag })}`,
  );
  await expect(ownership).toHaveAttribute("aria-pressed", "true");
  await expect(tags).toHaveAttribute("aria-label", "Tag filter, 1 active");
  await expect(
    page.getByText("No images found.", { exact: true }),
  ).toBeVisible();

  await addImageFilter(page, "Name", name);
  await expect(chip).toBeVisible();
  await expect(
    page.getByText("No loaded rows match the filters.", { exact: true }),
  ).toBeVisible();
  await page.setViewportSize({ width: 320, height: 900 });
  const emptyBounds = await page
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
    page.getByText("No images found.", { exact: true }),
  ).toBeVisible();
  expect(params().get("ownership")).toBe("project");
  expect(params().getAll("tag")).toEqual([tag]);
});
