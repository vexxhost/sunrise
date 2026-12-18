import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "./fixtures";
import { requestId } from "./support/fake-block-storage.mjs";
import { signInToLocalFixture } from "./support/local-session";

const messagesPath = "/compute/volumes/messages";

test.beforeEach(async ({ baseURL, context }) => {
  await signInToLocalFixture(context, baseURL);
});

test("returning from a backup report restores the filtered results page", async ({ page }) => {
  const filteredList = `${messagesPath}?type=VOLUME_BACKUP`;
  await page.goto(filteredList);
  const first = page.getByRole("link", { name: "Backup message 1", exact: true });
  const last = page.getByRole("link", { name: "Backup message 21", exact: true });
  const matchingMessages = page.getByRole("link", { name: "Matching messages", exact: true });
  await expect(first).toBeVisible();
  await expect(last).toHaveCount(0);

  await page.getByRole("button", { name: "Next message page" }).press("Enter");
  await expect(last).toBeVisible();
  await last.press("Enter");
  await expect(matchingMessages).toHaveAttribute("href", filteredList);
  await matchingMessages.press("Enter");
  await expect(last).toBeVisible();
  await expect(first).toHaveCount(0);

  await last.press("Enter");
  await expect(matchingMessages).toBeVisible();
  await page.goBack();
  await expect(last).toBeVisible();
  await expect(first).toHaveCount(0);

  await last.press("Enter");
  await page.getByRole("link", { name: "Messages for this request" }).press("Enter");
  await expect(page).toHaveURL(url => url.searchParams.get("q") === requestId && !url.searchParams.has("type"));
  await expect(page.getByRole("link", { name: "Related volume message" })).toBeVisible();
  await expect(last).toBeVisible();
});

test("an expired message page can be recovered with the keyboard at 320px", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 680 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.goto(messagesPath);
  const type = page.getByRole("combobox", { name: "Resource type" });
  await type.press("Enter");
  await page.getByRole("option", { name: "Volume snapshot" }).press("Enter");
  await page.getByRole("button", { name: "Search", exact: true }).press("Enter");
  await expect(page).toHaveURL(url => url.searchParams.get("type") === "VOLUME_SNAPSHOT");
  const inventory = page.getByRole("region", { name: "Block Storage messages", exact: true });
  const first = inventory.getByRole("link", { name: "Snapshot message 1", exact: true });
  await expect(first).toBeVisible();

  await inventory.getByRole("button", { name: "Next message page" }).press("Enter");
  await expect(inventory.getByRole("alert")).toContainText("This page is no longer available.");
  await inventory.getByRole("button", { name: "Return to first page" }).press("Enter");
  await expect(first).toBeVisible();
  await expect(type).toContainText("Volume snapshot");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  const results = await new AxeBuilder({ page })
    .include('form[aria-label="Search Block Storage messages"]')
    .include('section[aria-label="Block Storage messages"]')
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"])
    .analyze();
  expect(results.violations, "message search and inventory accessibility").toEqual([]);
});
