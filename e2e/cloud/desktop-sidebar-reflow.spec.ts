import { randomUUID } from "node:crypto";
import { expect, test } from "./fixtures";

test.use({ cloudReturnTo: "/compute/instances" });

test("the desktop sidebar resizes Instances immediately without losing its filter", async ({
  page,
}) => {
  await page.setViewportSize({ width: 920, height: 900 });
  const toggle = page.getByRole("button", {
    name: "Toggle Sidebar",
    exact: true,
  });
  const panel = page.locator('[data-slot="sidebar-container"]');
  const inset = page.locator('[data-slot="sidebar-inset"]');
  const gap = page.locator('[data-slot="sidebar-gap"]');
  const navigation = panel.locator('[data-slot="sidebar-inner"]');
  const instanceLink = navigation.locator('a[href="/compute/instances"]');
  const table = page.getByRole("table", { name: "instances", exact: true });
  const clearFilter = page.getByRole("button", { name: "Clear filters" });
  const mainLeft = () =>
    inset.evaluate((element) => element.getBoundingClientRect().left);
  const panelRight = () =>
    panel.evaluate((element) => element.getBoundingClientRect().right);

  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(
    table.getByRole("columnheader", { name: "Name", exact: true }),
  ).toBeVisible();
  await expect(gap).toHaveCSS("transition-duration", "0s");
  await expect(panel).toHaveCSS("transition-duration", "0s");
  const expandedLeft = await mainLeft();
  expect(expandedLeft).toBeGreaterThan(0);
  expect(await panelRight()).toBe(expandedLeft);

  const filter = page.getByRole("combobox", { name: "Filter", exact: true });
  await filter.click();
  await page
    .getByRole("option", { name: "Instance Name", exact: true })
    .click();
  await page.getByRole("option", { name: "Equals", exact: true }).click();
  await page.getByPlaceholder("Type value...").fill(randomUUID());
  await page.getByRole("option", { name: /^Use "/ }).click();
  await expect(clearFilter).toBeVisible();
  await expect(filter).toBeFocused();

  await instanceLink.press("Control+b");
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(navigation).toHaveAttribute("inert", "");
  await instanceLink.evaluate((element) => element.focus());
  await expect(toggle).toBeFocused();
  expect(await mainLeft()).toBe(0);
  expect(await panelRight()).toBe(0);
  await expect(
    table.getByRole("columnheader", { name: "Instance Name", exact: true }),
  ).toBeVisible();
  await expect(clearFilter).toBeVisible();
  await expect(
    table.getByText("No loaded rows match the filters.", { exact: true }),
  ).toBeVisible();

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(navigation).not.toHaveAttribute("inert", "");
  await expect(
    table.getByRole("columnheader", { name: "Name", exact: true }),
  ).toBeVisible();
  expect(await mainLeft()).toBe(expandedLeft);
  expect(await panelRight()).toBe(expandedLeft);
  await expect(clearFilter).toBeVisible();
});

test("the mobile sidebar still opens as an animated sheet with normal motion", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const toggle = page.getByRole("button", {
    name: "Toggle Sidebar",
    exact: true,
  });
  const sidebar = page.getByRole("dialog", { name: "Sidebar", exact: true });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(sidebar).toHaveCSS("animation-name", "enter");
  await expect(
    sidebar.getByRole("link", { name: "Instances", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sidebar).toHaveCount(0);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
});
