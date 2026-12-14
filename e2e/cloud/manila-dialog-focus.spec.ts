import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const button = (parent: Page | Locator, name: string) =>
  parent.getByRole("button", { name, exact: true });

for (const { route, intent, opener, title, list } of [
  {
    route: "/shared-file-systems/shares",
    intent: "share",
    opener: "Create share",
    title: "Create share",
    list: "Shares list",
  },
  {
    route: "/shared-file-systems/snapshots",
    intent: "share-snapshot",
    opener: "Create snapshot",
    title: "Create share snapshot",
    list: "Share snapshots list",
  },
]) {
  test.describe(list, () => {
    test.use({ cloudReturnTo: route });

    test("returns focus and discards a create draft", async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const trigger = button(page, opener);
      const dialog = page.getByRole("dialog", { name: title, exact: true });
      const name = dialog.getByRole("textbox", { name: "Name", exact: true });
      for (const action of ["Escape", "Cancel", "Close"]) {
        await trigger.press("Enter");
        await expect(name).toHaveValue("");
        await name.fill("unsaved-manila-draft");
        if (action === "Escape") await page.keyboard.press("Escape");
        else await button(dialog, action).press("Enter");
        await expect(dialog).toBeHidden();
        await expect(trigger).toBeFocused();
      }

      await page.goto(`${route}?create=${intent}`);
      await expect(name).toHaveValue("");
      await name.fill("unsaved-manila-draft");
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(page).toHaveURL(
        (url) => url.pathname === route && !url.searchParams.has("create"),
      );
      await expect(
        page.getByRole("region", { name: list, exact: true }),
      ).toBeFocused();
    });

    test("returns from the edit dialog to the Actions toolbar", async ({
      page,
    }) => {
      const region = page.getByRole("region", { name: list, exact: true });
      await expect(region).toBeVisible();
      const row = region
        .getByRole("row")
        .filter({
          has: page.getByRole("cell", { name: "Available", exact: true }),
        })
        .first();
      test.skip(!(await row.isVisible()), `Requires an available ${intent}`);
      await row.getByRole("checkbox", { name: "Select row" }).click();
      const actions = button(region, "Actions");
      await actions.press("Enter");
      const edit = page.getByRole("menuitem", {
        name: "Edit",
        exact: true,
      });
      await expect(edit).toBeEnabled();
      await edit.press("Enter");
      const dialog = page.getByRole("dialog", {
        name: intent === "share" ? "Edit share" : "Edit share snapshot",
        exact: true,
      });
      await expect(dialog).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(actions).toBeFocused();
    });
  });
}
