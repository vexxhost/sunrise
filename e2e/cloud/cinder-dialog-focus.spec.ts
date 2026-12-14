import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const button = (parent: Page | Locator, name: string) =>
  parent.getByRole("button", { name, exact: true });

async function dismiss(page: Page, dialog: Locator, action: string) {
  if (action === "Escape") await page.keyboard.press("Escape");
  else await button(dialog, action).press("Enter");
  await expect(dialog).toBeHidden();
}

for (const { route, kind, list } of [
  { route: "/compute/volumes", kind: "volume", list: "Volumes list" },
  { route: "/compute/snapshots", kind: "snapshot", list: "Snapshots list" },
]) {
  test.describe(list, () => {
    test.use({ cloudReturnTo: route });

    test("returns focus after closing create dialogs and direct create links", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const label = `Create ${kind}`;
      const trigger = button(page, label);
      const dialog = page.getByRole("dialog", { name: label, exact: true });
      const name = dialog.getByRole("textbox", { name: "Name", exact: true });

      for (const action of ["Escape", "Cancel", "Close"]) {
        await trigger.press("Enter");
        await expect(name).toHaveValue("");
        await name.fill("unsaved-storage-draft");
        await dismiss(page, dialog, action);
        await expect(trigger).toBeFocused();
      }

      await page.goto(`${route}?create=${kind}`);
      await expect(name).toHaveValue("");
      await name.fill("unsaved-storage-draft");
      await dismiss(page, dialog, "Escape");
      await expect(page).toHaveURL(
        (url) => url.pathname === route && !url.searchParams.has("create"),
      );
      await expect(
        page.getByRole("region", { name: list, exact: true }),
      ).toBeFocused();
    });

    test("returns from delete confirmation to the Actions toolbar", async ({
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
      test.skip(!(await row.isVisible()), `Requires an available ${kind}`);
      await row.getByRole("checkbox", { name: "Select row" }).click();
      const actions = button(region, "Actions");
      await actions.press("Enter");
      const remove = page.getByRole("menuitem", {
        name: "Delete",
        exact: true,
      });
      await expect(remove).toBeVisible();
      test.skip(await remove.isDisabled(), `Requires a deletable ${kind}`);
      await remove.press("Enter");
      const dialog = page.getByRole("dialog", {
        name: `Delete ${kind}s?`,
        exact: true,
      });
      await expect(dialog).toBeVisible();
      await dismiss(page, dialog, "Escape");
      await expect(actions).toBeFocused();
    });
  });
}
