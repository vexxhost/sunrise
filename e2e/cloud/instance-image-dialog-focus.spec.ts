import { expect, test } from "./fixtures";

test.use({ cloudReturnTo: "/compute/instances" });

for (const [command, title] of [
  ["Rebuild", "Rebuild instance"],
  ["Create snapshot", "Create instance snapshot"],
] as const) {
  test(`${command} restores focus to Instance actions`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const table = page.getByRole("table", { name: "instances", exact: true });
    await table
      .locator('a[href^="/compute/instances/"][href$="/overview"]')
      .first()
      .click();

    const actions = page.getByRole("button", {
      name: "Instance actions",
      exact: true,
    });
    const item = page.getByRole("menuitem", { name: command, exact: true });
    const dialog = page.getByRole("dialog", { name: title, exact: true });
    const name = dialog.getByRole("textbox", {
      name: "Snapshot name",
      exact: true,
    });

    for (const dismissal of ["Escape", "Close"]) {
      await actions.press("Enter");
      await expect(item).toBeVisible();
      test.skip(
        await item.isDisabled(),
        `${command} is unavailable for this instance`,
      );
      await item.press("Enter");
      await expect(dialog).toBeVisible();
      if (command === "Create snapshot" && (await name.isVisible())) {
        await expect(name).toHaveValue("");
        await name.fill("unsent-draft");
      }
      if (dismissal === "Escape") await page.keyboard.press("Escape");
      else
        await dialog
          .getByRole("button", { name: dismissal, exact: true })
          .last()
          .press("Enter");
      await expect(dialog).toBeHidden();
      await expect(actions).toBeFocused();
    }
  });
}
