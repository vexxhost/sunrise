import { expect, test } from "./fixtures";

const path = "/networking/subnet-pools";
test.use({ cloudReturnTo: path });

const actions = [
  {
    name: "subnet pool default",
    button: /^(Set as default|Clear default)$/,
    title: /^(Set|Clear) IPv[46] default pool\?$/,
    field: /^Enter the pool (name|ID) to confirm$/,
    invalid: "Not the pool name or ID",
  },
  {
    name: "subnet pool prefix removal",
    button: "Remove prefix",
    title: "Remove subnet pool prefix",
    field: "CIDR to remove",
    invalid: "2001:db8::/129",
  },
];

for (const { name, button, title, field, invalid } of actions) {
  test(`${name} returns focus after Escape, Cancel, and Close`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const table = page.getByRole("table", {
      name: "subnet pools",
      exact: true,
    });
    const unavailable = page.getByText("Subnet pools are unavailable", {
      exact: true,
    });
    await expect(table.or(unavailable)).toBeVisible();
    test.skip(await unavailable.isVisible(), "Requires subnet pool support");

    const link = table
      .getByRole("row")
      .filter({ has: page.getByRole("cell", { name: "Owned", exact: true }) })
      .locator(`a[href^="${path}/"]`)
      .first();
    test.skip(!(await link.isVisible()), "Requires an owned subnet pool");
    await link.click();
    await expect(
      page.getByRole("heading", { name: "Pool details", exact: true }),
    ).toBeVisible();
    const trigger = page.getByRole("button", { name: button, exact: true });
    test.skip(!(await trigger.isVisible()), `Requires access to ${name}`);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const dialog = page.getByRole("dialog", { name: title, exact: true });
    const confirmation = dialog.getByRole("textbox", {
      name: field,
      exact: true,
    });
    const confirm = dialog.getByRole("button", { name: button, exact: true });
    const originalUrl = page.url();
    await trigger.focus();

    for (const dismiss of ["Escape", "Cancel", "Close"]) {
      await page.keyboard.press("Enter");
      await expect(dialog).toBeVisible();
      await expect(confirm).toBeDisabled();
      if (await confirmation.isVisible()) {
        await expect(confirmation).toHaveValue("");
        await confirmation.fill(invalid);
        await expect(confirm).toBeDisabled();
      }
      if (dismiss === "Escape") {
        await page.keyboard.press("Escape");
      } else {
        await dialog
          .getByRole("button", { name: dismiss, exact: true })
          .press("Enter");
      }
      await expect(dialog).toBeHidden();
      await expect(trigger).toBeFocused();
      await expect(page).toHaveURL(originalUrl);
    }
  });
}
