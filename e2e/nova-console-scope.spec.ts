import { expect, test } from "./fixtures";
import { projectId } from "./support/fake-block-storage.mjs";
import { signInToLocalFixture } from "./support/local-session";

const serverId = "d7cd477a-f9a2-4f3d-bd1f-84dba2d87101";
const consolePath = `/console/${projectId}/${serverId}?protocol=vnc&region=RegionOne`;

test("console reconnect drops the old URL on failure and refuses to cross project scope", async ({ baseURL, context, page }) => {
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 390, height: 900 });
  await page.routeWebSocket("**/fixture-console-socket?*", () => {});
  await page.goto(`/compute/instances/${serverId}/console`);
  await expect(page.getByRole("link", { name: "Open in new tab" })).toHaveAttribute("href", consolePath);
  await page.goto(consolePath);

  const raw = page.getByRole("link", { name: "Open raw" });
  await expect(raw).toHaveAttribute("href", /fixture-\d+/);
  const firstUrl = await raw.getAttribute("href");
  const reconnect = page.getByRole("button", { name: "Reconnect" });
  await expect(reconnect).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);

  await reconnect.click();
  await expect(page.getByRole("status")).toHaveText("The cloud service could not complete this action. Try again shortly.");
  await expect(raw).toHaveCount(0);

  await reconnect.click();
  await expect.poll(() => raw.getAttribute("href")).not.toBe(firstUrl);
  await expect(raw).toHaveAttribute("href", /fixture-\d+/);

  await signInToLocalFixture(context, baseURL, "transfer-recipient");
  await reconnect.click();
  await expect(page.getByRole("heading", { name: "Console unavailable" })).toBeVisible();
  await expect(page.getByText("This console belongs to a different project or region.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Back to instances" })).toBeVisible();
  await expect(raw).toHaveCount(0);
  await expect(page.getByText("Fixture boot provenance")).toHaveCount(0);
});

test("a mismatched console link shows recovery without disclosing instance data", async ({ baseURL, context, page }) => {
  await signInToLocalFixture(context, baseURL);
  await page.goto(consolePath.replace("RegionOne", "RegionTwo"));
  await expect(page.getByRole("heading", { name: "Console unavailable" })).toBeVisible();
  await expect(page.getByText("This console belongs to a different project or region.")).toBeVisible();
  await expect(page.getByText("Fixture boot provenance")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Open raw" })).toHaveCount(0);
});
