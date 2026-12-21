import { expect, test } from "./fixtures";
import { signInToLocalFixture } from "./support/local-session";

for (const { kind, itemName, width } of [
  { kind: "volume", itemName: (index: number) => `Project disk ${index + 2}`, width: 1280 },
  { kind: "snapshot", itemName: (index: number) => `Source snapshot ${index + 3}`, width: 320 },
]) {
  test(`mixed ${kind} deletion retries only the explicitly rejected request`, async ({ baseURL, context, page }) => {
    await signInToLocalFixture(context, baseURL);
    await page.setViewportSize({ width, height: 480 });
    await page.goto(`/compute/${kind}s`);
    const table = page.getByRole("table", { name: `${kind}s`, exact: true });
    for (let index = 0; index < 5; index++) {
      const row = table.getByRole("row").filter({
        has: page.getByRole("link", { name: itemName(index), exact: true }),
      });
      await row.getByRole("checkbox", { name: "Select row", exact: true }).check();
    }

    await page.getByRole("button", { name: "Actions", exact: true }).press("Enter");
    await page.getByRole("menuitem", { name: "Delete", exact: true }).press("Enter");
    const review = page.getByRole("dialog", { name: `Delete ${kind}s?`, exact: true });
    await review.getByRole("button", { name: `Delete ${kind}s`, exact: true }).press("Enter");

    const result = page.getByRole("dialog", { name: "Deletion results", exact: true });
    const issues = result.getByRole("listitem");
    const issue = (index: number) => issues.filter({ has: page.getByText(itemName(index), { exact: true }) });
    await expect(result.getByText("1 of 5 deletion requests accepted.", { exact: true })).toBeFocused();
    await expect(issues).toHaveCount(4);
    await expect(issue(0)).toHaveCount(0);
    await expect(issue(1)).toContainText("Rejected (retry available).");
    await expect(issue(2)).toContainText(`Unconfirmed. Check this ${kind}'s status before trying again.`);
    await expect(issue(3)).toContainText("Rejected.");
    await expect(issue(4)).toContainText("does not have permission");

    await result.getByRole("button", { name: "Retry 1 request", exact: true }).press("Enter");
    await expect(result.getByText("2 of 5 deletion requests accepted.", { exact: true })).toBeFocused();
    await expect(issues).toHaveCount(3);
    await expect(issue(0)).toHaveCount(0);
    await expect(issue(1)).toHaveCount(0);
    await expect(issue(2)).toContainText("Unconfirmed.");
    await expect(result.getByText("Unexpected replay", { exact: false })).toHaveCount(0);
    await expect(result.getByRole("button", { name: /^Retry / })).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await result.getByRole("button", { name: "Close", exact: true }).last().press("Enter");
    await expect(result).toHaveCount(0);
  });
}
