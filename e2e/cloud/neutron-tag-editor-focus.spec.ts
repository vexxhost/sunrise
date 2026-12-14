import { expect, test } from "./fixtures";

const cases = [
  {
    collection: "networks",
    label: "network",
    heading: "Network details",
    tableName: /^networks$/i,
  },
  {
    collection: "floating-ips",
    label: "floating IP",
    heading: "Address details",
    tableName: /^floating IPs$/i,
  },
];

for (const { collection, label, heading, tableName } of cases) {
  const path = `/networking/${collection}`;
  test.describe(`${label} tags`, () => {
    test.use({ cloudReturnTo: path });

    test("keeps focus while editing drafts and returns it on dismissal", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const table = page.getByRole("table", { name: tableName });
      await expect(table).toBeVisible();
      const link = table.locator(`tbody a[href^="${path}/"]`).first();
      test.skip(
        !(await link.isVisible()),
        `Requires a ${label} in this project`,
      );
      await link.click();
      await expect(
        page.getByRole("heading", { name: heading, exact: true }),
      ).toBeVisible();
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ reducedMotion: "reduce" });

      const trigger = page.getByRole("button", {
        name: `Edit ${label} tags`,
        exact: true,
      });
      test.skip(
        !(await trigger.isVisible()),
        `Requires an owned ${label} with tag support`,
      );
      const dialog = page.getByRole("dialog", {
        name: new RegExp(`^Edit ${label} tags$`, "i"),
      });
      const fields = dialog.getByRole("textbox", { name: /^Tag \d+$/ });
      const add = dialog.getByRole("button", { name: "Add tag", exact: true });
      const remove = (number: number) =>
        dialog.getByRole("button", {
          name: `Remove tag ${number}`,
          exact: true,
        });
      const values = () =>
        fields.evaluateAll((elements) =>
          elements.map((element) => (element as HTMLTextAreaElement).value),
        );
      const url = page.url();
      await trigger.press("Enter");
      await expect(add).toBeVisible();
      const saved = await values();

      for (const action of ["Escape", "Cancel", "Close"]) {
        await expect(fields).toHaveCount(saved.length);
        expect(await values()).toEqual(saved);
        await add.press("Enter");
        const first = fields.nth(saved.length);
        await expect(first).toBeFocused();
        await first.fill("unsaved:first");
        await add.press("Enter");
        const last = fields.nth(saved.length + 1);
        await expect(last).toBeFocused();
        await last.fill("unsaved:last");
        await remove(saved.length + 1).press("Enter");
        await expect(first).toBeFocused();
        await expect(first).toHaveValue("unsaved:last");
        await remove(saved.length + 1).press("Enter");
        await expect(
          saved.length ? fields.nth(saved.length - 1) : add,
        ).toBeFocused();
        await add.press("Enter");
        await fields.last().fill("unsaved:discard");

        if (action === "Escape") await page.keyboard.press("Escape");
        else
          await dialog
            .getByRole("button", { name: action, exact: true })
            .press("Enter");
        await expect(dialog).toBeHidden();
        await expect(trigger).toBeFocused();
        await expect(page).toHaveURL(url);
        await page.keyboard.press("Enter");
        await expect(add).toBeVisible();
      }
      expect(await values()).toEqual(saved);
    });
  });
}
