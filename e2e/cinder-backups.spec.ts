import { expect, test } from "./fixtures";
import { attachedVolumeId, backupName, createdBackupName, disposableBackupId, incrementalBackupName, opaqueBackupFailure, opaqueFailureBackupName, restoredVolumeId, restoredVolumeName, unbackedVolumeId, unconfirmedRestoreName, volumeId } from "./support/fake-block-storage.mjs";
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
  await expect(inventory.getByRole("heading", { name: "Backup quotas" })).toHaveCount(0);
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
  await expect(dialog.getByText("The backup did not finish before the backup service restarted.", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("link", { name: "View messages", exact: true })).toHaveAttribute("href", `/compute/volumes/messages?q=${disposableBackupId}`);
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

test("backup details show a generic failure reason without exposing backend error text", async ({ baseURL, context, page }) => {
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto(`/compute/backups?${new URLSearchParams({ name: opaqueFailureBackupName })}`);
  await page.getByRole("button", { name: opaqueFailureBackupName, exact: true }).press("Enter");
  const dialog = page.getByRole("dialog", { name: opaqueFailureBackupName, exact: true });
  await expect(dialog.getByText("Failure reason", { exact: true })).toBeVisible();
  await expect(dialog.getByText("No user-readable failure reason is available.", { exact: true })).toBeVisible();
  await expect(dialog.getByText(opaqueBackupFailure, { exact: true })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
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
  await expect(dialog.getByRole("radio", { name: "Full", exact: true })).toBeChecked();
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

test("restoring a backup from the next page tracks the new volume", async ({ baseURL, context, page }) => {
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto(`/compute/backups?volume=${volumeId}`);
  await page.getByRole("button", { name: "Next backup page" }).press("Enter");
  const row = (name: string) => page.getByRole("row").filter({ has: page.getByRole("button", { name, exact: true }) });
  const failed = row(backupName).getByRole("checkbox", { name: "Select row" });
  const actions = page.getByRole("button", { name: "Actions", exact: true });
  const restore = page.getByRole("menuitem", { name: "Restore to new volume", exact: true });
  await failed.check();
  await actions.press("Enter");
  await expect(restore).toBeDisabled();
  await page.keyboard.press("Escape");
  await failed.uncheck();

  await row("Daily backup 22").getByRole("checkbox", { name: "Select row" }).check();
  await actions.press("Enter");
  await restore.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Restore to new volume", exact: true });
  await expect(dialog.getByRole("progressbar", { name: "Volumes projected quota usage" })).toBeVisible();
  await expect(dialog.getByRole("progressbar", { name: "Volume storage projected quota usage" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await expect(dialog.getByLabel("New volume name")).toHaveValue("Daily backup 22-restored");
  await dialog.getByLabel("New volume name").fill(unconfirmedRestoreName);
  await dialog.getByRole("button", { name: "Restore backup", exact: true }).press("Enter");
  await expect(dialog.getByRole("alert")).toContainText("A destination volume may have been created");
  await expect(dialog.getByRole("button", { name: "Restore backup", exact: true })).toBeDisabled();
  await expect(dialog.getByRole("link", { name: "View volumes", exact: true })).toHaveAttribute("href", `/compute/volumes?name=${unconfirmedRestoreName.replaceAll(" ", "+")}`);
  await dialog.getByRole("button", { name: "Close", exact: true }).last().press("Enter");
  await expect(dialog).toHaveCount(0);
  await actions.press("Enter");
  await restore.press("Enter");
  await dialog.getByLabel("New volume name").fill(restoredVolumeName);
  await dialog.getByRole("button", { name: "Restore backup", exact: true }).press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Volume restored", { exact: true })).toHaveCount(0);

  await page.goto("/compute/snapshots");
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Volume restored" });
  await expect(toast).toBeVisible({ timeout: 15_000 });
  await toast.getByRole("link", { name: "View volume", exact: true }).click();
  await expect(page).toHaveURL(`/compute/volumes/${restoredVolumeId}`);
  await expect(page.getByRole("heading", { name: restoredVolumeName, exact: true })).toBeVisible();
});

test("normal backup deletion blocks a parent and confirms the exact failed backup is gone", async ({ baseURL, context, page }) => {
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto(`/compute/backups?volume=${volumeId}`);
  const row = (name: string) => page.getByRole("row").filter({ has: page.getByRole("button", { name, exact: true }) });
  const actions = page.getByRole("button", { name: "Actions", exact: true });
  const remove = page.getByRole("menuitem", { name: "Delete backup", exact: true });
  await row("Daily backup 1").getByRole("checkbox", { name: "Select row" }).check();
  await actions.press("Enter");
  await page.keyboard.press("ArrowDown");
  await expect(remove).toBeFocused();
  await expect(remove).toBeDisabled();
  await expect(remove).toHaveAccessibleDescription("Delete dependent backups before deleting this backup.");
  await page.keyboard.press("Enter");
  await expect(remove).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(actions).toBeFocused();
  await page.getByRole("button", { name: "Next backup page" }).press("Enter");
  await expect(actions).toBeDisabled();

  const failed = row(backupName);
  await failed.getByRole("checkbox", { name: "Select row" }).check();
  await actions.press("Enter");
  await remove.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Delete backup?", exact: true });
  await expect(dialog.getByText(backupName, { exact: true })).toBeVisible();
  await expect(dialog.getByText(disposableBackupId, { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await dialog.getByRole("button", { name: "Cancel", exact: true }).press("Enter");
  await expect(actions).toBeFocused();
  await expect(failed).toBeVisible();
  await actions.press("Enter");
  await remove.press("Enter");
  await dialog.getByRole("button", { name: "Delete backup", exact: true }).press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Volume backup deleted", { exact: true })).toHaveCount(0);

  await page.goto("/compute/snapshots");
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Volume backup deleted" });
  await expect(toast).toBeVisible({ timeout: 15_000 });
  await toast.getByRole("link", { name: "View backups", exact: true }).click();
  await expect(page).toHaveURL("/compute/backups");
  const search = page.getByRole("searchbox", { name: "Backup name", exact: true });
  await search.fill(backupName);
  await search.press("Enter");
  await expect(page.getByText("No backups match this name", { exact: true }).filter({ visible: true })).toBeVisible();
});

test("selected backups share one confirmation and one notification for accepted deletions", async ({ baseURL, context, page }) => {
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto(`/compute/backups?volume=${volumeId}`);
  const backupNames = ["Daily backup 2", "Daily backup 3", "Daily backup 4", "Daily backup 5"];
  for (const name of backupNames) {
    await page.getByRole("row").filter({ has: page.getByRole("button", { name, exact: true }) })
      .getByRole("checkbox", { name: "Select row" }).check();
  }
  await expect(page.getByText("4 selected", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Clear selection", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Actions", exact: true }).press("Enter");
  const restore = page.getByRole("menuitem", { name: "Restore to new volume", exact: true });
  await expect(restore).toBeDisabled();
  await expect(restore).toHaveAccessibleDescription("Select one backup.");
  await page.getByRole("menuitem", { name: "Delete backup", exact: true }).press("Enter");
  const dialog = page.getByRole("dialog", { name: "Delete 4 backups?", exact: true });
  for (const name of backupNames) await expect(dialog.getByText(name, { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await dialog.getByRole("button", { name: "Delete 4 backups", exact: true }).press("Enter");
  const report = page.getByRole("dialog", { name: "Deletion results", exact: true });
  await expect(report.getByText("2 of 4 deletion requests accepted.", { exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(report.getByRole("list", { name: "Unresolved deletion requests" })).toBeFocused();
  const issues = report.getByRole("listitem");
  await expect(issues).toHaveCount(2);
  await expect(issues.filter({ hasText: backupNames[2] })).toContainText("Rejected.");
  await expect(issues.filter({ hasText: backupNames[3] })).toContainText("Unconfirmed. Check this backup's status before trying again.");
  await expect(report.getByRole("button", { name: /^(Delete|Retry)/ })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await report.getByRole("button", { name: "Close", exact: true }).last().press("Enter");
  await expect(report).toHaveCount(0);

  await page.goto("/compute/snapshots");
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "2 backups deleted" });
  await expect(toast).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(1);
  await toast.getByRole("link", { name: "View backups", exact: true }).click();
  for (const name of backupNames.slice(2)) await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
  for (const name of backupNames.slice(0, 2)) await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
});

test("an unconfirmed single backup deletion can only be closed", async ({ baseURL, context, page }) => {
  await signInToLocalFixture(context, baseURL);
  await page.goto(`/compute/backups?volume=${volumeId}`);
  const row = page.getByRole("row").filter({
    has: page.getByRole("button", { name: "Daily backup 5", exact: true }),
  });
  await row.getByRole("checkbox", { name: "Select row" }).check();
  await page.getByRole("button", { name: "Actions", exact: true }).press("Enter");
  await page.getByRole("menuitem", { name: "Delete backup", exact: true }).press("Enter");
  await page.getByRole("dialog", { name: "Delete backup?", exact: true })
    .getByRole("button", { name: "Delete backup", exact: true }).press("Enter");
  const report = page.getByRole("dialog", { name: "Deletion results", exact: true });
  await expect(report.getByText("No deletion requests were confirmed as accepted.", { exact: true })).toBeFocused();
  const issue = report.getByRole("listitem");
  await expect(issue).toContainText("Daily backup 5");
  await expect(issue).toContainText("Unconfirmed.");
  await expect(report.getByRole("button", { name: /^(Delete|Retry)/ })).toHaveCount(0);
  await report.getByRole("button", { name: "Close", exact: true }).last().press("Enter");
  await expect(report).toHaveCount(0);
});

test("an incremental backup requires a parent and retains its mode after navigation", async ({ baseURL, context, page }) => {
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 320, height: 680 });
  const dialog = page.getByRole("dialog", { name: "Create backup", exact: true });
  const incremental = dialog.getByRole("radio", { name: "Incremental", exact: true });
  const open = page.getByRole("button", { name: "Create backup", exact: true });
  await page.goto(`/compute/volumes/${unbackedVolumeId}`);
  await open.press("Enter");
  await expect(dialog.getByText("Incremental requires an available backup of this volume.")).toBeVisible();
  await expect(incremental).toBeDisabled();
  await expect(dialog.getByRole("radio", { name: "Full", exact: true })).toBeChecked();
  await expect(dialog.getByRole("button", { name: "Create backup", exact: true })).toBeEnabled();

  await page.goto(`/compute/volumes/${volumeId}`);
  await open.press("Enter");
  await expect(incremental).toBeEnabled();
  await incremental.click();
  await expect(incremental).toBeChecked();
  await expect(dialog.getByText("Both modes reserve the full volume size against backup quota.")).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await dialog.getByLabel("Backup name").fill(incrementalBackupName);
  await dialog.getByRole("button", { name: "Create backup", exact: true }).press("Enter");
  await expect(dialog).toHaveCount(0);

  await page.goto("/compute/snapshots");
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Volume backup ready" });
  await expect(toast).toBeVisible({ timeout: 15_000 });
  await toast.getByRole("link", { name: "View backups", exact: true }).click();
  await expect(page).toHaveURL(url => url.searchParams.get("volume") === volumeId && url.searchParams.get("name") === incrementalBackupName);
  await page.getByRole("button", { name: incrementalBackupName, exact: true }).press("Enter");
  await expect(page.getByRole("dialog", { name: incrementalBackupName, exact: true }).getByText("Incremental", { exact: true })).toBeVisible();
});
