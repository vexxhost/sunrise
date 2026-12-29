import { expect, test } from "./fixtures";
import { signInToLocalFixture } from "./support/local-session";

test("an exact Nova request opens even when it is absent from the activity history", async ({ baseURL, context, page }) => {
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 390, height: 900 });
  const path = "/compute/instances/d7cd477a-f9a2-4f3d-bd1f-84dba2d87102/action-log";
  const older = "req-d7cd477a-f9a2-4f3d-bd1f-84dba2d87103";
  const listed = "req-d7cd477a-f9a2-4f3d-bd1f-84dba2d87102";
  await page.goto(path);
  const history = page.getByRole("table", { name: "Activity history" });
  await expect(history.getByRole("link", { name: listed })).toBeVisible();
  await expect(history.getByText(older)).toHaveCount(0);

  const search = page.getByRole("searchbox", { name: "Request ID" });
  await search.fill(older);
  await search.press("Enter");
  await expect(page).toHaveURL(`${baseURL}${path}?request=${older}`);
  await expect(page.getByRole("table", { name: "Action events" }).getByText("compute_stop_instance")).toBeVisible();
  await expect(search).toBeFocused();
  await expect(history).toHaveCount(0);
  await expect(page.getByText("internal-fixture-host")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);

  await page.reload();
  await expect(page.getByRole("table", { name: "Action events" })).toBeVisible();
  await page.getByRole("link", { name: "All activity" }).click();
  await expect(history.getByRole("link", { name: listed })).toBeVisible();

  await history.getByRole("link", { name: listed }).click();
  await expect(page.getByRole("status")).toHaveText("This request is not available for the selected instance.");
  await expect(page.getByRole("button", { name: "Retry request" })).toBeVisible();
  await expect(history).toHaveCount(0);
});
