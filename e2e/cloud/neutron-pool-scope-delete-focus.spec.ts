import { expect, test } from "./fixtures";

for (const { resource, slug, heading } of [
  { resource: "subnet pool", slug: "subnet-pools", heading: "Pool details" },
  {
    resource: "address scope",
    slug: "address-scopes",
    heading: "Scope details",
  },
]) {
  test.describe(`Delete ${resource}`, () => {
    const path = `/networking/${slug}`;
    test.use({ cloudReturnTo: path });

    test("returns focus and clears the typed confirmation after dismissal", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const table = page.getByRole("table", {
        name: `${resource}s`,
        exact: true,
      });
      const unavailable = page.getByText(`${resource}s are unavailable`, {
        exact: false,
      });
      await expect(table.or(unavailable)).toBeVisible();
      test.skip(await unavailable.isVisible(), `Requires ${resource} support`);

      const link = table
        .getByRole("row")
        .filter({ has: page.getByRole("cell", { name: "Owned", exact: true }) })
        .locator(`a[href^="${path}/"]`)
        .first();
      test.skip(!(await link.isVisible()), `Requires an owned ${resource}`);
      await link.click();
      await expect(
        page.getByRole("heading", { name: heading, exact: true }),
      ).toBeVisible();

      const trigger = page.getByRole("button", { name: "Delete", exact: true });
      test.skip(
        !(await trigger.isVisible()),
        `Requires permission to manage this ${resource}`,
      );
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const label = `Delete ${resource}`;
      const dialog = page.getByRole("dialog", {
        name: `${label}?`,
        exact: true,
      });
      const confirm = dialog.getByRole("button", { name: label, exact: true });
      const input = dialog.getByRole("textbox", {
        name: /^Enter the (pool|scope) (name|ID) to confirm$/,
      });
      const originalUrl = page.url();
      await trigger.focus();

      for (const action of ["Escape", "Cancel", "Close"]) {
        await page.keyboard.press("Enter");
        await expect(dialog).toBeVisible();
        await expect(confirm).toBeDisabled();
        // A pool with ongoing dependencies can omit the confirmation field.
        if (await input.isVisible()) {
          await expect(input).toHaveValue("");
          await input.fill("Not the resource name or ID");
          await expect(confirm).toBeDisabled();
        }
        if (action === "Escape") {
          await page.keyboard.press("Escape");
        } else {
          await dialog
            .getByRole("button", { name: action, exact: true })
            .press("Enter");
        }
        await expect(dialog).toBeHidden();
        await expect(trigger).toBeFocused();
        await expect(page).toHaveURL(originalUrl);
      }
    });
  });
}
