import { expect, test } from "./fixtures";

const resources = [
  {
    resource: "subnet pool",
    slug: "subnet-pools",
    triggerName: "Edit",
    detailsHeading: "Pool details",
  },
  {
    resource: "address group",
    slug: "address-groups",
    triggerName: "Edit address group",
    detailsHeading: "Metadata",
  },
];

for (const { resource, slug, triggerName, detailsHeading } of resources) {
  test.describe(`Edit ${resource}`, () => {
    const path = `/networking/${slug}`;
    test.use({ cloudReturnTo: path });

    test("restores focus on dismissal and reopens with saved values", async ({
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
        page.getByRole("heading", { name: detailsHeading, exact: true }),
      ).toBeVisible();

      const trigger = page.getByRole("button", {
        name: triggerName,
        exact: true,
      });
      test.skip(
        !(await trigger.isVisible()),
        `Requires permission to edit this ${resource}`,
      );
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const dialog = page.getByRole("dialog", {
        name: `Edit ${resource}`,
        exact: true,
      });
      const name = dialog.getByRole("textbox", { name: "Name", exact: true });
      const description = dialog.getByRole("textbox", {
        name: "Description",
        exact: true,
      });
      const url = page.url();
      await trigger.press("Enter");
      await expect(name).toBeFocused();
      const originalName = await name.inputValue();
      const originalDescription = await description.inputValue();

      for (const dismiss of ["Escape", "Cancel", "Close"]) {
        await expect(name).toHaveValue(originalName);
        await expect(description).toHaveValue(originalDescription);
        await name.fill("Discarded edit");
        await description.fill("Discarded description");
        if (dismiss === "Escape") {
          await page.keyboard.press("Escape");
        } else {
          await dialog
            .getByRole("button", { name: dismiss, exact: true })
            .press("Enter");
        }
        await expect(dialog).toBeHidden();
        await expect(trigger).toBeFocused();
        await expect(page).toHaveURL(url);
        await page.keyboard.press("Enter");
        await expect(name).toBeFocused();
      }

      await expect(name).toHaveValue(originalName);
      await expect(description).toHaveValue(originalDescription);
    });
  });
}
