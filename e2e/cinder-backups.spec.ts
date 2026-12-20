import { expect, test } from "./fixtures";
import { attachedVolumeId, backupName, createdBackupName, volumeId } from "./support/fake-block-storage.mjs";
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

test("a full backup is tracked after leaving the volume detail", async ({ baseURL, context, page }) => {
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto(`/compute/volumes/${attachedVolumeId}`);
  await expect(page.getByRole("button", { name: "Create backup", exact: true })).toBeDisabled();
  await page.goto(`/compute/volumes/${volumeId}`);
  await page.getByRole("button", { name: "Create backup", exact: true }).press("Enter");
  const dialog = page.getByRole("dialog", { name: "Create backup", exact: true });
  await expect(dialog.getByRole("progressbar", { name: "Volume backups projected quota usage" })).toBeVisible();
  await expect(dialog.getByRole("progressbar", { name: "Backup storage projected quota usage" })).toBeVisible();
  await expect(dialog.getByLabel("Backup name")).toHaveValue("Fixture source volume-backup");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await dialog.getByLabel("Backup name").fill(createdBackupName);
  await dialog.getByRole("button", { name: "Create backup", exact: true }).press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Volume backup ready", { exact: true })).toHaveCount(0);

  await page.goto("/compute/snapshots");
  await expect(page.getByRole("heading", { name: "Snapshots", exact: true })).toBeVisible();
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Volume backup ready" });
  await expect(toast).toBeVisible({ timeout: 15_000 });
  await toast.getByRole("link", { name: "View backups", exact: true }).click();
  await expect(page).toHaveURL(url => url.pathname === "/compute/backups" &&
    url.searchParams.get("volume") === volumeId && url.searchParams.get("name") === createdBackupName);
  await expect(page.getByRole("button", { name: createdBackupName, exact: true })).toBeVisible();
});
