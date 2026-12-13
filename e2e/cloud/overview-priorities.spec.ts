import { expect, test } from "./fixtures";

test("Overview keeps project health and recent operations ahead of shortcuts", async ({
  page,
}) => {
  const health = page.getByRole("region", { name: "Project health" });
  const operations = page.getByRole("region", { name: "Recent operations" });
  const shortcuts = page.getByRole("region", { name: "Quick access" });

  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(health).toBeVisible();
    await expect(operations).toBeVisible();
    await expect(shortcuts).toBeVisible();
    const healthBounds = (await health.boundingBox())!;
    const activityBounds = (await operations.boundingBox())!;
    const shortcutsBounds = (await shortcuts.boundingBox())!;
    expect(healthBounds.y).toBeLessThanOrEqual(activityBounds.y);
    expect(activityBounds.y + activityBounds.height).toBeLessThan(
      shortcutsBounds.y,
    );
    expect(
      await page.evaluate(() => {
        const { scrollWidth, clientWidth } = document.documentElement;
        return scrollWidth - clientWidth;
      }),
    ).toBe(0);
  }

  const coverage = health
    .locator("summary")
    .filter({ hasText: "Check coverage" });
  if (await coverage.count()) {
    await coverage.press("Enter");
    await expect(
      health
        .getByRole("heading", { name: /^(Resource|Quota) checks$/ })
        .first(),
    ).toBeVisible();
    await coverage.press("Space");
    await expect(coverage).toBeFocused();
  }

  await operations.getByRole("link", { name: "View notifications" }).click();
  await expect(page).toHaveURL(/\/notifications$/);
});
