import { expect, test } from "./fixtures";

test.use({ cloudReturnTo: "/networking/ports" });

test("Create port returns keyboard focus after Escape, Cancel, and Close", async ({
  page,
}) => {
  const create = page.getByRole("button", { name: "Create port", exact: true });
  const dialog = page.getByRole("dialog", { name: "Create port", exact: true });
  const name = dialog.getByLabel("Name", { exact: true });

  await expect(create).toBeEnabled();
  await create.focus();
  await page.keyboard.press("Enter");
  await expect(name).toBeFocused();
  await name.fill("unsaved port draft");
  await name.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(create).toBeFocused();

  for (const action of ["Cancel", "Close"]) {
    await page.keyboard.press("Enter");
    await expect(name).toBeFocused();
    await expect(name).toHaveValue("");
    await dialog
      .getByRole("button", { name: action, exact: true })
      .press("Enter");
    await expect(dialog).toBeHidden();
    await expect(create).toBeFocused();
  }
});

test("cancelling a direct Create port link preserves the list URL and focus", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/networking/ports?create=port&focusCheck=keep#ports");
  const dialog = page.getByRole("dialog", { name: "Create port", exact: true });
  const name = dialog.getByLabel("Name", { exact: true });
  const create = page.getByRole("button", { name: "Create port", exact: true });

  await expect(name).toBeFocused();
  await name.fill("unsaved port draft");
  await dialog
    .getByRole("button", { name: "Cancel", exact: true })
    .press("Enter");
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/networking\/ports\?focusCheck=keep#ports$/);
  await expect(create).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(name).toBeFocused();
  await expect(name).toHaveValue("");
});

test("global search can reopen Create port on the same list", async ({
  page,
}) => {
  const search = page.getByRole("button", { name: /^Search Sunrise/ });
  const searchInput = page.getByPlaceholder(
    "Search pages, resources, services, and actions...",
  );
  const create = page.getByRole("button", { name: "Create port", exact: true });
  const dialog = page.getByRole("dialog", { name: "Create port", exact: true });
  const name = dialog.getByLabel("Name", { exact: true });

  for (let attempt = 0; attempt < 2; attempt++) {
    await search.click();
    await searchInput.fill("create port");
    await page.getByRole("option", { name: /^Create port/ }).click();
    await expect(page).toHaveURL(/\/networking\/ports\?create=port$/);
    await expect(name).toBeFocused();
    await expect(name).toHaveValue("");
    await name.fill("discarded port draft");
    await name.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(/\/networking\/ports$/);
    await expect(create).toBeFocused();
  }
});
