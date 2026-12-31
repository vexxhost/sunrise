import { expect, test } from "./fixtures";
import { projectId } from "./support/fake-block-storage.mjs";
import { signInToLocalFixture } from "./support/local-session";

test("mixed Nova stops report failures and retry only a rejected write", async ({ baseURL, context, page }) => {
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 320, height: 560 });
  await page.goto("/compute/instances");
  const table = page.getByRole("table", { name: "instances", exact: true });
  const names = ["Accepted", "Retryable", "Unconfirmed", "Denied", "Preflight"].map((label) => `Fixture ${label} instance`);
  for (const name of names) {
    const row = table.getByRole("row").filter({ has: page.getByRole("link", { name, exact: true }) });
    await row.getByRole("checkbox", { name: "Select row", exact: true }).check();
  }
  await page.getByRole("button", { name: "Actions", exact: true }).press("Enter");
  await page.getByRole("menuitem", { name: "Stop", exact: true }).press("Enter");
  await page.getByRole("dialog", { name: "Stop instances?", exact: true })
    .getByRole("button", { name: "Stop", exact: true }).press("Enter");

  const result = page.getByRole("dialog", { name: "Action results", exact: true });
  const issues = result.getByRole("listitem");
  const issue = (index: number) => issues.filter({ has: page.getByText(names[index], { exact: true }) });
  await expect(result.getByText("1 of 5 requests accepted.", { exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(result.getByRole("list", { name: "Unresolved requests" })).toBeFocused();
  await expect(issues).toHaveCount(4);
  await expect(issue(0)).toHaveCount(0);
  await expect(issue(1)).toContainText("Rejected (retry available).");
  await expect(issue(2)).toContainText("Unconfirmed. Check instance Activity");
  await expect(issue(3)).toContainText("does not have permission");
  await expect(issue(4)).toContainText("too many requests");
  await expect(issue(4)).not.toContainText("retry available");
  await expect(result.getByRole("link", { name: /^View activity/ })).toHaveCount(1);
  const activityLink = issue(2).getByRole("link", { name: /^View activity/ });
  const activityPath = `/compute/instances/3a80cfde-1504-402c-8e7c-83961f217003/action-log?project=${projectId}&region=RegionOne`;
  await expect(activityLink).toHaveAttribute("href", activityPath);
  const popup = page.waitForEvent("popup");
  await activityLink.press("Enter");
  const activity = await popup;
  await expect(activity).toHaveURL(activityPath);
  await expect(activity.getByText("No actions recorded for this instance.")).toBeVisible();
  await expect(result).toBeVisible();

  await result.getByRole("button", { name: "Retry 1 request", exact: true }).press("Enter");
  await expect(result.getByText("2 of 5 requests accepted.", { exact: true })).toBeFocused();
  await expect(issues).toHaveCount(3);
  await expect(issue(0)).toHaveCount(0);
  await expect(issue(1)).toHaveCount(0);
  await expect(issue(2)).toContainText("Unconfirmed.");
  await expect(issue(4)).toContainText("too many requests");
  await expect(result.getByRole("button", { name: /^Retry / })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await result.getByRole("button", { name: "Close", exact: true }).last().press("Enter");
  await expect(result).toHaveCount(0);

  await signInToLocalFixture(context, baseURL, "transfer-recipient");
  await activity.goto(activityPath);
  await expect(activity.getByRole("heading", { name: "Instance unavailable" })).toBeVisible();
  await expect(activity.getByText("This instance link belongs to a different project or region.")).toBeVisible();
  await expect(activity.getByText(names[2], { exact: true })).toHaveCount(0);
});
