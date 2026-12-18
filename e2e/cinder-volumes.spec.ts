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
  await actions.press("Enter");
  await page.getByRole("menuitem", { name: "Detach from instance", exact: true }).press("Enter");
  const dialog = page.getByRole("dialog", { name: "Detach volume" });
  await expect(dialog.getByRole("combobox", { name: "Attachment" })).toContainText(attachedInstance);
  await dialog.getByRole("button", { name: "Cancel", exact: true }).press("Enter");
  await expect(dialog).toHaveCount(0);

  await page.getByRole("button", { name: "Next volume page" }).press("Enter");
  await expect(older).toBeVisible();
  await expect(first).toHaveCount(0);
  await expect(actions).toBeDisabled();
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
