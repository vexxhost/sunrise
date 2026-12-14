import { expect, test } from "./fixtures";

test.use({ cloudReturnTo: "/compute/instances" });

test("cancelling instance deletion returns focus to the list or detail menu", async ({
  page,
}) => {
  const table = page.getByRole("table", { name: "instances", exact: true });
  const instanceLink = 'a[href^="/compute/instances/"][href$="/overview"]';
  const row = table
    .getByRole("row")
    .filter({ has: page.locator(instanceLink) })
    .first();
  const instance = row.locator(instanceLink);
  await expect(instance).toBeVisible();
  await row
    .getByRole("checkbox", { name: "Select row", exact: true })
    .press("Space");
  const toolbar = page.getByRole("button", { name: "Actions", exact: true });
  const deletion = page.getByRole("menuitem", { name: "Delete", exact: true });
  const dialog = page.getByRole("dialog", {
    name: "Delete instances?",
    exact: true,
  });
  await toolbar.press("Enter");
  test.skip(
    await deletion.isDisabled(),
    "The selected instance cannot be deleted",
  );
  await deletion.press("Enter");
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole("button", { name: "Cancel", exact: true })
    .press("Enter");
  await expect(dialog).toBeHidden();
  await expect(toolbar).toBeFocused();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await instance.click();
  const actions = page.getByRole("button", {
    name: "Instance actions",
    exact: true,
  });
  await actions.press("Enter");
  test.skip(
    await deletion.isDisabled(),
    "The instance state changed before opening detail actions",
  );
  await deletion.press("Enter");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(actions).toBeFocused();
});
