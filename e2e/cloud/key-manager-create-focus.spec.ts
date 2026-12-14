import { expect, test } from "./fixtures";

for (const item of [
  {
    list: "secrets",
    intent: "secret",
    heading: "Secrets",
    open: "Create secret",
    dialog: "Create secret",
    name: "Name",
  },
  {
    list: "containers",
    intent: "secret-container",
    heading: "Secret Containers",
    open: "Create container",
    dialog: "Create secret container",
    name: "Name",
  },
  {
    list: "orders",
    intent: "secret-order",
    heading: "Key Orders",
    open: "Generate key",
    dialog: "Generate key material",
    name: "Generated resource name",
  },
]) {
  const path = `/key-manager/${item.list}`;

  test.describe(item.heading, () => {
    test.use({ cloudReturnTo: path });

    test("returns focus and discards a create draft", async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const dialog = page.getByRole("dialog", {
        name: item.dialog,
        exact: true,
      });
      const trigger = page.getByRole("button", {
        name: item.open,
        exact: true,
      });
      const name = dialog.getByRole("textbox", {
        name: item.name,
        exact: true,
      });
      for (const action of ["Escape", "Cancel", "Close"]) {
        await trigger.press("Enter");
        await expect(name).toHaveValue("");
        await name.fill("unsaved-key-manager-draft");
        if (action === "Escape") await page.keyboard.press("Escape");
        else
          await dialog
            .getByRole("button", { name: action, exact: true })
            .press("Enter");
        await expect(dialog).toBeHidden();
        await expect(trigger).toBeFocused();
      }

      await page.goto(`${path}?create=${item.intent}`);
      await expect(name).toHaveValue("");
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(page).toHaveURL(
        (url) => url.pathname === path && !url.searchParams.has("create"),
      );
      await expect(
        page.getByRole("heading", { name: item.heading, exact: true }),
      ).toBeFocused();
    });
  });
}
