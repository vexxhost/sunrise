import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

function createDialog(page: Page, resource: string) {
  const label = `Create ${resource}`;
  const dialog = page.getByRole("dialog", { name: label, exact: true });
  return {
    trigger: page.getByRole("button", { name: label, exact: true }),
    dialog,
    name: dialog.getByLabel("Name", { exact: true }),
  };
}

for (const resource of ["network", "port"]) {
  const path = `/networking/${resource}s`;
  const createPath = `${path}?create=${resource}`;

  test.describe(`Create ${resource}`, () => {
    test.use({ cloudReturnTo: path });

    test("returns keyboard focus after Escape, Cancel, and Close", async ({
      page,
    }) => {
      const { trigger, dialog, name } = createDialog(page, resource);
      await expect(trigger).toBeEnabled();
      await trigger.focus();

      for (const action of ["Escape", "Cancel", "Close"]) {
        await page.keyboard.press("Enter");
        await expect(name).toBeFocused();
        await expect(name).toHaveValue("");
        await name.fill("unsaved draft");
        if (action === "Escape") {
          await name.press("Escape");
        } else {
          await dialog
            .getByRole("button", { name: action, exact: true })
            .press("Enter");
        }
        await expect(dialog).toBeHidden();
        await expect(trigger).toBeFocused();
      }
    });

    test("cancelling a direct link preserves the list URL and focus", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const anchor = `#${resource}s`;
      await page.goto(`${createPath}&focusCheck=keep${anchor}`);
      const { trigger, dialog, name } = createDialog(page, resource);

      await expect(name).toBeFocused();
      await name.fill("unsaved draft");
      await dialog
        .getByRole("button", { name: "Cancel", exact: true })
        .press("Enter");
      await expect(dialog).toBeHidden();
      await expect(page).toHaveURL(`${path}?focusCheck=keep${anchor}`);
      await expect(trigger).toBeFocused();

      await page.keyboard.press("Enter");
      await expect(name).toBeFocused();
      await expect(name).toHaveValue("");
    });

    test("global search can reopen the dialog on the same list", async ({
      page,
    }) => {
      const search = page.getByRole("button", { name: /^Search Sunrise/ });
      const searchInput = page.getByPlaceholder(
        "Search pages, resources, services, and actions...",
      );
      const { trigger, dialog, name } = createDialog(page, resource);

      for (let attempt = 0; attempt < 2; attempt++) {
        await search.click();
        await searchInput.fill(`create ${resource}`);
        await page
          .getByRole("option", { name: new RegExp(`^Create ${resource}`) })
          .click();
        await expect(page).toHaveURL(createPath);
        await expect(name).toBeFocused();
        await expect(name).toHaveValue("");
        await name.fill("discarded draft");
        await name.press("Escape");
        await expect(dialog).toBeHidden();
        await expect(page).toHaveURL(path);
        await expect(trigger).toBeFocused();
      }
    });
  });
}
