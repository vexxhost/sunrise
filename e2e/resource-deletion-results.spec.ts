import { expect, test } from "./fixtures";
import { signInToLocalFixture } from "./support/local-session";

for (const fixture of [
  {
    path: "/shared-file-systems/user-messages", tableName: "user messages", listName: "User messages list", width: 320,
    title: "Delete user messages?", confirm: "Delete messages", countLabel: "deletion requests accepted",
    names: ["Accepted", "Retryable", "Unconfirmed", "Denied", "Preflight"].map((label) => `Fixture ${label} message`),
    lastIssue: "too many requests", firstStillListed: true,
  },
  {
    path: "/compute/key-pairs", tableName: "key pairs", listName: "Key pairs list", width: 1280,
    title: "Delete key pairs?", confirm: "Delete key pairs", countLabel: "key pairs deleted",
    names: ["confirmed", "retryable", "unconfirmed", "denied", "unacknowledged"].map((label) => `fixture-${label}-key`),
    lastIssue: "Unconfirmed.", firstStillListed: false,
  },
]) {
  test(`mixed ${fixture.tableName} deletion keeps unconfirmed records out of retries`, async ({ baseURL, context, page }) => {
    await signInToLocalFixture(context, baseURL);
    await page.setViewportSize({ width: fixture.width, height: 560 });
    await page.goto(fixture.path);
    const table = page.getByRole("region", { name: fixture.listName, exact: true }).getByRole("table");
    const row = (index: number) => table.getByRole("row").filter({ hasText: fixture.names[index] });
    for (let index = 0; index < fixture.names.length; index++) {
      await row(index).getByRole("checkbox", { name: "Select row", exact: true }).check();
    }

    await page.getByRole("button", { name: "Actions", exact: true }).press("Enter");
    await page.getByRole("menuitem", { name: "Delete", exact: true }).press("Enter");
    await page.getByRole("dialog", { name: fixture.title, exact: true })
      .getByRole("button", { name: fixture.confirm, exact: true }).press("Enter");

    const report = page.getByRole("dialog", { name: "Deletion results", exact: true });
    const issues = report.getByRole("listitem");
    const issue = (index: number) => issues.filter({ hasText: fixture.names[index] });
    const summary = (count: number) => report.getByText(`${count} of 5 ${fixture.countLabel}.`, { exact: true });
    await expect(summary(1)).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(report.getByRole("list", { name: "Unresolved deletion requests" })).toBeFocused();
    await expect(issues).toHaveCount(4);
    await expect(issue(1)).toContainText("Rejected (retry available).");
    await expect(issue(2)).toContainText("Unconfirmed.");
    await expect(issue(3)).toContainText("does not have permission");
    await expect(issue(4)).toContainText(fixture.lastIssue);
    await expect(issue(4)).not.toContainText("retry available");

    await report.getByRole("button", { name: "Retry 1 request", exact: true }).press("Enter");
    await expect(summary(2)).toBeFocused();
    await expect(issues).toHaveCount(3);
    await expect(issue(0)).toHaveCount(0);
    await expect(issue(1)).toHaveCount(0);
    await expect(issue(2)).toContainText("Unconfirmed.");
    await expect(issue(4)).toContainText(fixture.lastIssue);
    await expect(report.getByRole("button", { name: /^Retry / })).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(fixture.width);
    await report.getByRole("button", { name: "Close", exact: true }).last().press("Enter");
    await expect(report).toHaveCount(0);
    await expect(row(0)).toHaveCount(fixture.firstStillListed ? 1 : 0);
  });
}
