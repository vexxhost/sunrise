import { expect, test } from "./fixtures";
import { signInToLocalFixture } from "./support/local-session";

test("mixed image deletions count only confirmed removals and retry one rejected write", async ({ baseURL, context, page }) => {
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 320, height: 560 });
  await page.goto("/compute/images");
  const table = page.getByRole("table", { name: "images", exact: true });
  const names = ["Confirmed", "Retryable", "Unconfirmed", "Denied", "Unacknowledged"]
    .map((label) => `Fixture ${label} image`);
  for (const name of names) {
    const row = table.getByRole("row").filter({ hasText: name });
    await row.getByRole("checkbox", { name: "Select row", exact: true }).check();
  }
  await page.getByRole("button", { name: "Actions", exact: true }).press("Enter");
  await page.getByRole("menuitem", { name: "Delete", exact: true }).press("Enter");
  await page.getByRole("dialog", { name: "Delete images?", exact: true })
    .getByRole("button", { name: "Delete images", exact: true }).press("Enter");

  const report = page.getByRole("dialog", { name: "Deletion results", exact: true });
  const issues = report.getByRole("listitem");
  const issue = (index: number) => issues.filter({ hasText: names[index] });
  await expect(report.getByText("1 of 5 images deleted.", { exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(report.getByRole("list", { name: "Unresolved image deletions" })).toBeFocused();
  await expect(issues).toHaveCount(4);
  await expect(issue(0)).toHaveCount(0);
  await expect(issue(1)).toContainText("Rejected (retry available).");
  await expect(issue(2)).toContainText("Unconfirmed. Check the image list");
  await expect(issue(3)).toContainText("does not have permission");
  await expect(issue(4)).toContainText("Unconfirmed.");

  await report.getByRole("button", { name: "Retry 1 request", exact: true }).press("Enter");
  await expect(report.getByText("2 of 5 images deleted.", { exact: true })).toBeFocused();
  await expect(issues).toHaveCount(3);
  await expect(issue(0)).toHaveCount(0);
  await expect(issue(1)).toHaveCount(0);
  await expect(issue(2)).toContainText("Unconfirmed.");
  await expect(issue(4)).toContainText("Unconfirmed.");
  await expect(report.getByRole("button", { name: /^Retry / })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await report.getByRole("button", { name: "Close", exact: true }).last().press("Enter");
  await expect(report).toHaveCount(0);
  await expect(table.getByRole("row").filter({ hasText: names[0] })).toHaveCount(0);
  await expect(table.getByRole("row").filter({ hasText: names[1] })).toHaveCount(0);
});
