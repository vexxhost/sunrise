import { expect, test } from "./fixtures";

test.use({ cloudReturnTo: "/compute/instances" });

test("Edit details discards canceled drafts and returns focus to Actions", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const table = page.getByRole("table", { name: "instances", exact: true });
  await expect(table).toBeVisible();
  await table
    .locator('a[href^="/compute/instances/"][href$="/overview"]')
    .first()
    .click();

  const actions = page.getByRole("button", {
    name: "Instance actions",
    exact: true,
  });
  const item = page.getByRole("menuitem", {
    name: "Edit details",
    exact: true,
  });
  const dialog = page.getByRole("dialog", {
    name: "Edit instance details",
    exact: true,
  });
  const name = dialog.getByRole("textbox", {
    name: "Display name",
    exact: true,
  });
  let originalName: string | undefined;
  for (const dismissal of ["Escape", "Cancel", "Close"]) {
    await actions.press("Enter");
    await expect(item).toBeVisible();
    test.skip(
      await item.isDisabled(),
      "Edit details is unavailable for this instance",
    );
    await item.press("Enter");
    await expect(dialog).toBeVisible();
    originalName ??= await name.inputValue();
    await expect(name).toHaveValue(originalName);
    await name.fill(`${originalName.slice(0, 200)} scratch edit`);
    if (dismissal === "Escape") await page.keyboard.press("Escape");
    else
      await dialog
        .getByRole("button", { name: dismissal, exact: true })
        .press("Enter");
    await expect(dialog).toBeHidden();
    await expect(actions).toBeFocused();
  }
});

for (const [command, title] of [
  ["Resize", "Resize instance"],
  ["Edit tags", "Edit instance tags"],
  ["Edit metadata", "Edit metadata"],
] as const) {
  test(`${command} returns focus to the instance Actions menu`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const table = page.getByRole("table", { name: "instances", exact: true });
    const instances = table.locator(
      'a[href^="/compute/instances/"][href$="/overview"]',
    );
    await expect(table).toBeVisible();
    await instances.first().click();

    const actions = page.getByRole("button", {
      name: "Instance actions",
      exact: true,
    });
    const item = page.getByRole("menuitem", { name: command, exact: true });
    const dialog = page.getByRole("dialog", { name: title, exact: true });
    for (const dismissal of ["Escape", "Cancel", "Close"]) {
      await actions.press("Enter");
      await expect(item).toBeVisible();
      test.skip(
        await item.isDisabled(),
        `${command} is unavailable for this instance`,
      );
      await item.press("Enter");
      await expect(dialog).toBeVisible();
      if (dismissal === "Escape") await page.keyboard.press("Escape");
      else
        await dialog
          .getByRole("button", { name: dismissal, exact: true })
          .press("Enter");
      await expect(dialog).toBeHidden();
      await expect(actions).toBeFocused();
    }
  });
}
