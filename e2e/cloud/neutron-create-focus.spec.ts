import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

function createDialog(page: Page, label: string, field: string) {
  const dialog = page.getByRole("dialog", { name: label, exact: true });
  const draft = dialog.getByLabel(field, { exact: true });
  return {
    trigger: page.getByRole("button", { name: label, exact: true }),
    dialog,
    draft,
    initialFocus: field === "Name" ? draft : dialog.locator(":focus"),
  };
}

const dialogs = [
  { resource: "network", label: "Create network", field: "Name" },
  { resource: "port", label: "Create port", field: "Name" },
  { resource: "router", label: "Create router", field: "Name" },
  {
    resource: "floating-ip",
    label: "Allocate floating IP",
    field: "Description",
  },
];

for (const { resource, label, field } of dialogs) {
  const path = `/networking/${resource}s`;
  const createPath = `${path}?create=${resource}`;

  test.describe(label, () => {
    test.use({ cloudReturnTo: path });

    test("returns keyboard focus after Escape, Cancel, and Close", async ({
      page,
    }) => {
      const { trigger, dialog, draft, initialFocus } = createDialog(
        page,
        label,
        field,
      );
      await expect(trigger).toBeEnabled();
      await trigger.focus();

      for (const action of ["Escape", "Cancel", "Close"]) {
        await page.keyboard.press("Enter");
        await expect(initialFocus).toBeFocused();
        await expect(draft).toHaveValue("");
        await draft.fill("unsaved draft");
        if (action === "Escape") {
          await draft.press("Escape");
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
      const { trigger, dialog, draft, initialFocus } = createDialog(
        page,
        label,
        field,
      );

      await expect(initialFocus).toBeFocused();
      await draft.fill("unsaved draft");
      await dialog
        .getByRole("button", { name: "Cancel", exact: true })
        .press("Enter");
      await expect(dialog).toBeHidden();
      await expect(page).toHaveURL(`${path}?focusCheck=keep${anchor}`);
      await expect(trigger).toBeFocused();

      await page.keyboard.press("Enter");
      await expect(initialFocus).toBeFocused();
      await expect(draft).toHaveValue("");
    });

    test("global search can reopen the dialog on the same list", async ({
      page,
    }) => {
      const search = page.getByRole("button", { name: /^Search Sunrise/ });
      const searchInput = page.getByPlaceholder(
        "Search pages, resources, services, and actions...",
      );
      const { trigger, dialog, draft, initialFocus } = createDialog(
        page,
        label,
        field,
      );

      for (let attempt = 0; attempt < 2; attempt++) {
        await search.click();
        await searchInput.fill(label);
        await page
          .getByRole("option", { name: new RegExp(`^${label}`) })
          .click();
        await expect(page).toHaveURL(createPath);
        await expect(initialFocus).toBeFocused();
        await expect(draft).toHaveValue("");
        await draft.fill("discarded draft");
        await draft.press("Escape");
        await expect(dialog).toBeHidden();
        await expect(page).toHaveURL(path);
        await expect(trigger).toBeFocused();
      }
    });
  });
}
