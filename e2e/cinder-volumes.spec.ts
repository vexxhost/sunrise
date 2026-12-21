import { expect, test } from "./fixtures";
import { attachedInstance, olderVolumeName } from "./support/fake-block-storage.mjs";
import { signInToLocalFixture } from "./support/local-session";

test("the project volume list pages and searches without carrying selection between pages", async ({ baseURL, context, page }) => {
  await signInToLocalFixture(context, baseURL);
  const path = "/compute/volumes";
  await page.goto(path);
  const table = page.getByRole("table", { name: "volumes", exact: true });
  const first = table.getByRole("link", { name: "Fixture source volume", exact: true });
  const older = table.getByRole("link", { name: olderVolumeName, exact: true });
  const attached = table.getByRole("row").filter({
    has: page.getByRole("link", { name: "Project disk 1", exact: true }),
  });
  const actions = page.getByRole("button", { name: "Actions", exact: true });
  await expect(first).toBeVisible();
  await expect(older).toHaveCount(0);
  await expect(attached.getByRole("link", { name: "1 reported attachment" })).toBeVisible();
  await attached.getByRole("checkbox", { name: "Select row" }).check();
  await expect(page.getByText("1 selected", { exact: true })).toBeVisible();
  await actions.press("Enter");
  const remove = page.getByRole("menuitem", { name: "Delete", exact: true });
  await expect(remove).toBeDisabled();
  await expect(remove).toHaveAccessibleDescription("Detach this volume before deleting it.");
  await page.getByRole("menuitem", { name: "Detach from instance", exact: true }).press("Enter");
  const dialog = page.getByRole("dialog", { name: "Detach volume" });
  await expect(dialog.getByRole("combobox", { name: "Attachment" })).toContainText(attachedInstance);
  await dialog.getByRole("button", { name: "Cancel", exact: true }).press("Enter");
  await expect(dialog).toHaveCount(0);

  await page.getByRole("button", { name: "Next volume page" }).press("Enter");
  await expect(older).toBeVisible();
  await expect(first).toHaveCount(0);
  await expect(actions).toBeDisabled();
  await expect(page.getByText("0 selected", { exact: true })).toBeVisible();
  await older.press("Enter");
  await expect(page.getByRole("heading", { name: olderVolumeName, exact: true })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(path);
  await expect(older).toBeVisible();
  await expect(first).toHaveCount(0);
  await expect(actions).toBeDisabled();
  await page.getByRole("button", { name: "Previous volume page" }).press("Enter");
  await expect(first).toBeVisible();

  await page.setViewportSize({ width: 320, height: 680 });
  await page.getByRole("searchbox", { name: "Volume name" }).fill(olderVolumeName);
  await page.getByRole("combobox", { name: "Status", exact: true }).press("Enter");
  await page.getByRole("option", { name: "Error", exact: true }).press("Enter");
  await page.getByRole("button", { name: "Search", exact: true }).press("Enter");
  await expect(page).toHaveURL(url => url.searchParams.get("name") === olderVolumeName &&
    url.searchParams.get("status") === "error");
  await expect(older).toBeVisible();
  await expect(first).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  await page.getByRole("link", { name: "Clear search", exact: true }).press("Enter");
  await expect(page).toHaveURL(path);
  await expect(first).toBeVisible();
  await expect(older).toHaveCount(0);
});

test("the selection summary tracks the page and excludes filtered rows from actions", async ({ baseURL, context, page }) => {
  await signInToLocalFixture(context, baseURL);
  await page.goto("/compute/volumes");
  const table = page.getByRole("table", { name: "volumes", exact: true });
  const selectPage = table.getByRole("checkbox", { name: "Select all rows on this page", exact: true });
  const rows = table.getByRole("checkbox", { name: "Select row", exact: true });
  const clear = page.getByRole("button", { name: "Clear selection", exact: true });
  const actions = page.getByRole("button", { name: "Actions", exact: true });
  const filter = page.getByRole("combobox", { name: "Filter page", exact: true });
  await expect(table.getByRole("link", { name: "Fixture source volume", exact: true })).toBeVisible();
  const rowCount = await rows.count();
  expect(rowCount).toBeGreaterThan(1);
  await expect(clear).toBeDisabled();
  const actionsBefore = await actions.boundingBox();
  await selectPage.press("Space");
  await expect(selectPage).toBeChecked();
  await expect(page.getByText(`${rowCount} selected`, { exact: true })).toBeVisible();
  expect(await actions.boundingBox()).toEqual(actionsBefore);
  await actions.press("Enter");
  const createBackup = page.getByRole("menuitem", { name: "Create backup", exact: true });
  await expect(createBackup).toBeDisabled();
  await expect(createBackup).toHaveAccessibleDescription("Select one volume.");
  await expect(page.getByRole("menuitem", { name: "Delete", exact: true }))
    .toHaveAccessibleDescription("Project disk 1: Detach this volume before deleting it.");
  await page.keyboard.press("Escape");

  await filter.click();
  await page.getByRole("option", { name: "Name", exact: true }).click();
  await page.getByRole("option", { name: "Equals", exact: true }).click();
  await page.getByRole("option", { name: "Project disk 1", exact: true }).click();
  await expect(page.getByText("1 selected", { exact: true })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "selected" })).toContainText(`${rowCount - 1} hidden by filters`);
  await actions.press("Enter");
  await page.getByRole("menuitem", { name: "Detach from instance", exact: true }).press("Enter");
  const dialog = page.getByRole("dialog", { name: "Detach volume" });
  await expect(dialog.getByRole("combobox", { name: "Attachment" })).toContainText(attachedInstance);
  await dialog.getByRole("button", { name: "Cancel", exact: true }).press("Enter");
  await expect(dialog).toHaveCount(0);

  await rows.uncheck();
  await expect(actions).toBeDisabled();
  await expect(clear).toBeEnabled();
  await clear.press("Enter");
  await expect(clear).toBeFocused();
  await expect(clear).toBeDisabled();
  await expect(page.getByText("0 selected", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Clear filters", exact: true }).click();
  await expect(rows).toHaveCount(rowCount);
  await expect(table.getByRole("checkbox", { checked: true })).toHaveCount(0);
});
