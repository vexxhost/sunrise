import { expect, test } from "./fixtures";

test.describe("Nova key pairs", () => {
  const path = "/compute/key-pairs";
  test.use({ cloudReturnTo: path });

  test("discards an unsent import and restores focus", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const add = page.getByRole("button", { name: "Add key pair", exact: true });
    const dialog = page.getByRole("dialog", {
      name: "Add key pair",
      exact: true,
    });
    const name = dialog.getByRole("textbox", { name: "Name", exact: true });
    const importTab = dialog.getByRole("tab", { name: "Import public key" });
    const publicKey = dialog.getByRole("textbox", { name: "Public key" });

    await add.press("Enter");
    await importTab.click();
    await name.fill("unsent-draft");
    await publicKey.fill("synthetic unsent public key draft");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(add).toBeFocused();

    await add.press("Enter");
    await expect(name).toHaveValue("");
    await importTab.click();
    await expect(publicKey).toHaveValue("");
    await dialog
      .getByRole("button", { name: "Cancel", exact: true })
      .press("Enter");
    await expect(add).toBeFocused();

    await page.goto(`${path}?create=key-pair&keep=1`);
    await expect(name).toHaveValue("");
    await dialog
      .getByRole("button", { name: "Close", exact: true })
      .press("Enter");
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(
      (url) => url.pathname === path && url.search === "?keep=1",
    );
    await expect(
      page.getByRole("region", { name: "Key pairs list", exact: true }),
    ).toBeFocused();
  });
});

test.describe("Nova server groups", () => {
  test.use({ cloudReturnTo: "/compute/server-groups" });

  test("returns focus and discards a create draft", async ({ page }) => {
    const open = page.getByRole("button", {
      name: "Create server group",
      exact: true,
    });
    const dialog = page.getByRole("dialog", {
      name: "Create server group",
      exact: true,
    });
    const name = dialog.getByRole("textbox", { name: "Name", exact: true });
    for (const action of ["Escape", "Cancel", "Close"]) {
      await open.press("Enter");
      await expect(name).toHaveValue("");
      await name.fill("unsent-draft");
      if (action === "Escape") await page.keyboard.press("Escape");
      else
        await dialog
          .getByRole("button", { name: action, exact: true })
          .press("Enter");
      await expect(dialog).toBeHidden();
      await expect(open).toBeFocused();
    }
  });
});
