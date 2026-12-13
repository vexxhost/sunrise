import { expect, test } from "./fixtures";

test.use({ cloudReturnTo: "/compute/instances" });

test("the palette opens without motion, and closing returns focus and clears search", async ({
  page,
}) => {
  const trigger = page.getByRole("button", { name: /^Search Sunrise/ });
  const dialog = page.getByRole("dialog", { name: "Search Sunrise" });
  const input = dialog.getByRole("combobox");
  const backdrop = page.locator('[data-slot="dialog-overlay"]');
  const caller = page.getByRole("button", {
    name: "Launch instance",
    exact: true,
  });

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await trigger.click();
    await expect(input).toBeFocused();
    await expect(dialog).toHaveCSS("animation-name", "none");
    await expect(backdrop).toHaveCSS("animation-name", "none");
    await page.keyboard.press("Escape");
    await expect(backdrop).toHaveCount(0);
    await expect(trigger).toBeFocused();
  }

  await caller.press("Control+k");
  await expect(input).toBeFocused();
  await expect(dialog).toHaveCSS("animation-name", "none");
  await input.fill("instances");
  await input.dispatchEvent("keydown", {
    key: "k",
    ctrlKey: true,
    repeat: true,
    bubbles: true,
    cancelable: true,
  });
  await expect(input).toHaveValue("instances");

  await page.keyboard.press("Control+k");
  await expect(input).toHaveCount(0);
  await expect(caller).toBeFocused();
  await page.keyboard.press("Meta+k");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(caller).toBeFocused();

  await page.keyboard.press("Control+k");
  await input.fill("instances");
  await dialog.getByRole("option", { name: /^Instances\b/ }).click();
  await expect(page).toHaveURL(/\/compute\/instances$/);
  await expect(caller).toBeFocused();
});

test("shared dialogs, popovers, and the mobile sidebar respect reduced motion", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const settingsTrigger = page.getByRole("button", { name: "Table settings" });
  const settings = page.getByRole("dialog", { name: "Table Settings" });
  const backdrop = page.locator('[data-slot="dialog-overlay"]');

  await settingsTrigger.click();
  await expect(settings).toHaveCSS("animation-name", "enter");
  await page.keyboard.press("Escape");
  await expect(settingsTrigger).toBeFocused();

  await page.emulateMedia({ reducedMotion: "reduce" });
  await settingsTrigger.click();
  await expect(settings).toHaveCSS("animation-name", "none");
  await expect(backdrop).toHaveCSS("animation-name", "none");
  await expect(settings).toHaveCSS("transition-property", "none");
  await page.keyboard.press("Escape");
  await expect(settingsTrigger).toBeFocused();

  const filter = page.getByRole("combobox", { name: "Filter", exact: true });
  const popover = page.locator('[data-slot="popover-content"]');
  await filter.click();
  await expect(page.getByPlaceholder("Search fields...")).toBeFocused();
  await expect(popover).toHaveCSS("animation-name", "none");
  await page.keyboard.press("Escape");
  await expect(filter).toBeFocused();

  await page.setViewportSize({ width: 390, height: 844 });
  const sidebar = page.getByRole("dialog", { name: "Sidebar", exact: true });
  await page
    .getByRole("button", { name: "Toggle Sidebar", exact: true })
    .click();
  await expect(sidebar).toHaveCSS("animation-name", "none");
  await expect(sidebar).toHaveCSS("transition-property", "none");
  await expect(page.locator('[data-slot="sheet-overlay"]')).toHaveCSS(
    "animation-name",
    "none",
  );
  await page.keyboard.press("Escape");
  await expect(sidebar).toHaveCount(0);
});
