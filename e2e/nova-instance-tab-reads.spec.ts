import { expect, test } from "./fixtures";
import { signInToLocalFixture } from "./support/local-session";

test("instance tabs read only their own catalogs and share the Overview Nova discovery", async ({ baseURL, context, page, request }) => {
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 390, height: 900 });
  const reads = async () => {
    const response = await request.get("http://127.0.0.1:18888/fixture-instance-detail-reads");
    expect(response.ok()).toBe(true);
    return response.json() as Promise<{ flavors: number; computeDiscovery: number; networkDiscovery: number }>;
  };
  const before = await reads();
  await page.goto("/compute/instances/d7cd477a-f9a2-4f3d-bd1f-84dba2d87103/action-log");
  await expect(page.getByRole("table", { name: "Activity history" })).toBeVisible();
  expect(await reads()).toEqual(before);

  await page.getByRole("tab", { name: "Console" }).click();
  await expect(page.getByRole("button", { name: "Launch console" })).toBeVisible();
  expect(await reads()).toEqual(before);

  await page.getByRole("tab", { name: "Networking" }).click();
  await expect(page.getByRole("heading", { name: "Floating IPs", exact: true })).toBeVisible();
  const networking = { ...before, networkDiscovery: before.networkDiscovery + 1 };
  expect(await reads()).toEqual(networking);

  await page.getByRole("tab", { name: "Overview" }).click();
  await expect(page.getByText("fixture-instance", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Fixture data disk", exact: true })).toBeVisible();
  await expect.poll(reads).toEqual({
    ...networking,
    flavors: before.flavors + 1,
    computeDiscovery: before.computeDiscovery + 1,
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});
