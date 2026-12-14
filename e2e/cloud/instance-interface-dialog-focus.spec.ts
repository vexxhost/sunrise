import { expect, test } from "./fixtures";

test.use({ cloudReturnTo: "/compute/instances" });

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const table = page.getByRole("table", { name: "instances", exact: true });
  await expect(table).toBeVisible();
  await table
    .locator('a[href^="/compute/instances/"][href$="/overview"]')
    .first()
    .click();
  await page.getByRole("tab", { name: "Networking", exact: true }).click();
  await expect(
    page.getByText("Loading instance interfaces...", { exact: true }),
  ).toBeHidden();
});

test("Attach interface resets its mode and returns focus to the trigger", async ({
  page,
}) => {
  const attach = page.getByRole("button", {
    name: "Attach interface",
    exact: true,
  });
  const dialog = page.getByRole("dialog", {
    name: "Attach interface",
    exact: true,
  });
  await expect(attach).toBeVisible();
  test.skip(await attach.isDisabled(), "Interface changes are unavailable");

  for (const dismissal of ["Escape", "Cancel", "Close"]) {
    await attach.press("Enter");
    await expect(
      dialog.getByRole("tab", { name: "New port", selected: true }),
    ).toBeVisible();
    await dialog.getByRole("tab", { name: "Existing port" }).click();
    await expect(
      dialog.getByRole("tab", { name: "Existing port", selected: true }),
    ).toBeVisible();
    if (dismissal === "Escape") await page.keyboard.press("Escape");
    else
      await dialog
        .getByRole("button", { name: dismissal, exact: true })
        .press("Enter");
    await expect(dialog).toBeHidden();
    await expect(attach).toBeFocused();
  }
});

test("Canceling Detach interfaces returns focus to the selected rows' Actions menu", async ({
  page,
}) => {
  const interfaces = page.getByRole("region", {
    name: "Instance interfaces",
    exact: true,
  });
  const selected = interfaces
    .getByRole("checkbox", { name: "Select row", exact: true })
    .first();
  test.skip(!(await selected.isVisible()), "No instance interfaces to select");
  await selected.click();

  const actions = interfaces.getByRole("button", { name: "Actions", exact: true });
  await actions.press("Enter");
  const item = page.getByRole("menuitem", {
    name: "Detach interfaces",
    exact: true,
  });
  await expect(item).toBeVisible();
  test.skip(await item.isDisabled(), "Interface changes are unavailable");
  await item.press("Enter");
  const dialog = page.getByRole("dialog", {
    name: "Detach interfaces?",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole("button", { name: "Cancel", exact: true })
    .press("Enter");
  await expect(dialog).toBeHidden();
  await expect(actions).toBeFocused();
});
