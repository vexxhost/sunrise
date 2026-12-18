import { expect, test } from "./fixtures";
import { backupName, volumeId } from "./support/fake-block-storage.mjs";
import { signInToLocalFixture } from "./support/local-session";

test("backup name search finds later rows and keeps the other filters", async ({ baseURL, context, page }) => {
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto("/compute/backups");
  const inventory = page.getByRole("region", { name: "Backup inventory", exact: true });
  const daily = inventory.getByRole("button", { name: "Daily backup 1", exact: true });
  const nightly = inventory.getByRole("button", { name: backupName, exact: true });
  const nameInput = page.getByRole("searchbox", { name: "Backup name", exact: true });
  await expect(daily).toBeVisible();
  await expect(inventory.getByText("21 used", { exact: true })).toBeVisible();
  await expect(nightly).toHaveCount(0);

  await nameInput.fill(backupName);
  await nameInput.press("Enter");
  await expect(page).toHaveURL(url => url.searchParams.get("name") === backupName);
  await expect(nightly).toBeVisible();
  await expect(daily).toHaveCount(0);

  const status = page.getByRole("combobox", { name: "Backup status", exact: true });
  await status.press("Enter");
  await page.getByRole("option", { name: "Error", exact: true }).press("Enter");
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

  await page.getByRole("link", { name: "Clear name", exact: true }).press("Enter");
  await expect(page).toHaveURL(url =>
    url.searchParams.get("volume") === volumeId &&
    url.searchParams.get("status") === "error" &&
    !url.searchParams.has("name"),
  );
  await expect(nameInput).toBeEmpty();
  await expect(nightly).toBeVisible();
  await page.goBack();
  await expect(nameInput).toHaveValue(backupName);

  await nameInput.fill("Nightly");
  await nameInput.press("Enter");
  await expect(inventory.getByText("No backups match these filters", { exact: true }).filter({ visible: true })).toBeVisible();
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
