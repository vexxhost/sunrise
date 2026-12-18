import { expect, test } from "./fixtures";
import { backupName, volumeId } from "./support/fake-block-storage.mjs";
import { signInToLocalFixture } from "./support/local-session";

test("backup search applies name and status together and keeps the source filter", async ({ baseURL, context, page }) => {
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto("/compute/backups");
  const inventory = page.getByRole("region", { name: "Backup inventory", exact: true });
  const daily = inventory.getByRole("button", { name: "Daily backup 1", exact: true });
  const nightly = inventory.getByRole("button", { name: backupName, exact: true });
  const nameInput = page.getByRole("searchbox", { name: "Backup name", exact: true });
  await expect(daily).toBeVisible();
  await expect(inventory.getByText("22 used", { exact: true })).toBeVisible();
  await expect(nightly).toHaveCount(0);

  await nameInput.fill(backupName);
  await page.getByRole("combobox", { name: "Status", exact: true }).press("Enter");
  await page.getByRole("listbox").getByRole("option", { name: "Error", exact: true }).press("Enter");
  await expect(page).toHaveURL("/compute/backups");
  await expect(nameInput).toHaveValue(backupName);
  await page.getByRole("button", { name: "Search", exact: true }).press("Enter");
  await expect(page).toHaveURL(url => url.searchParams.get("status") === "error" && url.searchParams.get("name") === backupName);
  await expect(nightly).toBeVisible();
  await nightly.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("link", { name: "View source volume", exact: true })).toBeVisible();
  await dialog.getByRole("link", { name: "View backups from this volume" }).press("Enter");
  await expect(page).toHaveURL(url =>
    url.searchParams.get("volume") === volumeId &&
    url.searchParams.get("status") === "error" &&
    url.searchParams.get("name") === backupName,
  );
  await expect(dialog).toHaveCount(0);
  await expect(nightly).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  await page.getByRole("link", { name: "Clear search", exact: true }).press("Enter");
  await expect(page).toHaveURL(`/compute/backups?volume=${volumeId}`);
  await expect(nameInput).toBeEmpty();
  await expect(daily).toBeVisible();
  await expect(nightly).toHaveCount(0);
  await page.goBack();
  await expect(nameInput).toHaveValue(backupName);

  await nameInput.fill("Nightly");
  await nameInput.press("Enter");
  await expect(inventory.getByText("No backups match these filters", { exact: true }).filter({ visible: true })).toBeVisible();
});

test("an expired backup page can restart without clearing the status filter", async ({ baseURL, context, page }) => {
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 320, height: 680 });
  const path = `/compute/backups?volume=${volumeId}&status=available`;
  await page.goto(path);
  const daily = page.getByRole("button", { name: "Daily backup 1", exact: true });
  await expect(daily).toBeVisible();
  await page.getByRole("button", { name: "Next backup page" }).press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: "This backup page is no longer available." })).toBeVisible();
  await page.getByRole("button", { name: "Return to first page" }).press("Enter");
  await expect(daily).toBeVisible();
  await expect(page).toHaveURL(path);
  await expect(page.getByRole("combobox", { name: "Status", exact: true })).toContainText("Available");
  await expect(page.getByRole("button", { name: "Return to first page" })).toHaveCount(0);
});

test("returning from a backup source volume restores the filtered inventory page", async ({ baseURL, context, page }) => {
  await signInToLocalFixture(context, baseURL);
  const path = `/compute/backups?volume=${volumeId}`;
  await page.goto(path);
  const daily = page.getByRole("button", { name: "Daily backup 1", exact: true });
  const nightly = page.getByRole("button", { name: backupName, exact: true });
  await expect(daily).toBeVisible();
  await page.getByRole("button", { name: "Next backup page" }).press("Enter");
  await expect(nightly).toBeVisible();
  await nightly.press("Enter");
  await page.getByRole("dialog").getByRole("link", { name: "View source volume", exact: true }).press("Enter");
  await expect(page.getByRole("heading", { name: "Fixture source volume", exact: true })).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(path);
  await expect(nightly).toBeVisible();
  await expect(daily).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.getByRole("link", { name: "Clear source volume", exact: true }).press("Enter");
  await expect(page).toHaveURL("/compute/backups");
  await expect(daily).toBeVisible();
  await expect(nightly).toHaveCount(0);
});
