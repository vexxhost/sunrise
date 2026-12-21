import { expect, test } from "./fixtures";
import { volumeId } from "./support/fake-block-storage.mjs";
import { signInToLocalFixture } from "./support/local-session";

test("volume details open the paged Snapshots table for that source only", async ({ baseURL, context, page }) => {
  await signInToLocalFixture(context, baseURL);
  const path = "/compute/snapshots";
  await page.goto(`/compute/volumes/${volumeId}`);
  await page.getByRole("link", { name: "View in Snapshots", exact: true }).press("Enter");
  await expect(page).toHaveURL(`${path}?volume=${volumeId}`);
  await expect(page.getByRole("button", { name: "Copy source volume ID" })).toBeVisible();
  const table = page.getByRole("table", { name: "snapshots", exact: true });
  const first = table.getByRole("row").filter({ has: page.getByRole("link", { name: "Source snapshot 1", exact: true }) });
  const last = table.getByRole("row").filter({ has: page.getByRole("link", { name: "Source snapshot 21", exact: true }) });
  const other = table.getByRole("link", { name: "Other volume snapshot", exact: true });
  const actions = page.getByRole("button", { name: "Actions", exact: true });
  await expect(first).toBeVisible();
  await expect(other).toHaveCount(0);
  await expect(last).toHaveCount(0);
  await first.getByRole("checkbox", { name: "Select row" }).check();
  await expect(actions).toBeEnabled();
  await table.getByRole("row").filter({
    has: page.getByRole("link", { name: "Source snapshot 2", exact: true }),
  }).getByRole("checkbox", { name: "Select row" }).check();
  await actions.press("Enter");
  const remove = page.getByRole("menuitem", { name: "Delete", exact: true });
  await expect(remove).toBeFocused();
  await expect(remove).toBeDisabled();
  await expect(remove).toHaveAccessibleDescription("Source snapshot 2: Only available or failed snapshots can be deleted.");
  await page.keyboard.press("Space");
  await expect(remove).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Next snapshot page" }).press("Enter");
  await expect(last).toBeVisible();
  await expect(first).toHaveCount(0);
  await expect(actions).toBeDisabled();
  await page.setViewportSize({ width: 320, height: 680 });
  await expect(table).toHaveAttribute("data-layout", "compact");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await last.getByRole("checkbox", { name: "Select row" }).check();
  await actions.press("Enter");
  await page.getByRole("menuitem", { name: "Delete", exact: true }).press("Enter");
  const dialog = page.getByRole("dialog", { name: "Delete snapshots?" });
  await expect(dialog.getByText("Source snapshot 21", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).press("Enter");
  await expect(dialog).toHaveCount(0);

  await last.getByRole("link", { name: "Source snapshot 21", exact: true }).press("Enter");
  await expect(page.getByRole("heading", { name: "Source snapshot 21", exact: true })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(`${path}?volume=${volumeId}`);
  await expect(last).toBeVisible();
  await expect(first).toHaveCount(0);
  await expect(actions).toBeDisabled();

  await last.getByRole("link", { name: "Source snapshot 21", exact: true }).press("Enter");
  await page.getByRole("link", { name: "View snapshots from this volume" }).press("Enter");
  await expect(page).toHaveURL(`${path}?volume=${volumeId}`);
  await expect(first).toBeVisible();
  await page.getByRole("link", { name: "Clear source volume" }).press("Enter");
  await expect(page).toHaveURL(path);
  await expect(other).toBeVisible();

  await page.goto(`${path}?volume=${volumeId}&volume=${volumeId}`);
  await expect(page.getByRole("alert").filter({ hasText: "Invalid source volume ID." })).toBeVisible();
  await expect(table).toHaveCount(0);

  await page.goto(`${path}?volume=2de94315-4fb9-4c3b-ba79-a397035fe199`);
  await expect(table.getByText("No snapshots found for this volume", { exact: true })).toBeVisible();
});

test("the project inventory pages across volumes and searches older snapshots", async ({ baseURL, context, page }) => {
  await signInToLocalFixture(context, baseURL);
  const path = "/compute/snapshots";
  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto(path);
  const table = page.getByRole("table", { name: "snapshots", exact: true });
  const other = table.getByRole("link", { name: "Other volume snapshot", exact: true });
  const older = table.getByRole("link", { name: "Source snapshot 21", exact: true });
  const next = page.getByRole("button", { name: "Next snapshot page" });
  await expect(table).toHaveAttribute("data-layout", "compact");
  await expect(other).toBeVisible();
  await expect(older).toHaveCount(0);
  await next.press("Enter");
  await expect(older).toBeVisible();
  await expect(other).toHaveCount(0);
  await page.getByRole("button", { name: "Previous snapshot page" }).press("Enter");
  await expect(other).toBeVisible();

  await page.getByRole("searchbox", { name: "Snapshot name" }).fill("Source snapshot 21");
  await page.getByRole("combobox", { name: "Status", exact: true }).press("Enter");
  await page.getByRole("listbox").getByRole("option", { name: "Error", exact: true }).press("Enter");
  await page.getByRole("button", { name: "Search", exact: true }).press("Enter");
  await expect(page).toHaveURL(url => url.searchParams.get("name") === "Source snapshot 21" &&
    url.searchParams.get("status") === "error" && !url.searchParams.has("volume"));
  await expect(older).toBeVisible();
  await expect(other).toHaveCount(0);
  await expect(next).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  await page.getByRole("link", { name: "Clear search", exact: true }).press("Enter");
  await expect(page).toHaveURL(path);
  await expect(other).toBeVisible();
  await expect(older).toHaveCount(0);
});
