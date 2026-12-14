import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const path = "/dns/zones";
test.use({ cloudReturnTo: path });

const button = (parent: Page | Locator, name: string) =>
  parent.getByRole("button", { name, exact: true });

async function dismiss(page: Page, dialog: Locator, action: string) {
  if (action === "Escape") await page.keyboard.press("Escape");
  else await button(dialog, action).press("Enter");
  await expect(dialog).toBeHidden();
}

async function primaryZoneRow(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  const table = page
    .getByRole("region", { name: "DNS zones list", exact: true })
    .getByRole("table");
  const unavailable = page.getByRole("heading", {
    name: "Designate service is unavailable",
    exact: true,
  });
  await expect(table.or(unavailable)).toBeVisible();
  test.skip(await unavailable.isVisible(), "Requires Designate");
  const edit = table
    .getByRole("button", { name: /^Edit .+/ })
    .and(page.locator(":enabled"))
    .first();
  test.skip(!(await edit.isVisible()), "Requires an editable primary DNS zone");
  const label = (await edit.getAttribute("aria-label"))!;
  const row = table.getByRole("row").filter({ has: button(page, label) });
  return {
    row,
    edit: button(row, label),
    remove: button(row, label.replace(/^Edit /, "Delete ")),
  };
}

async function checkCancelPaths(page: Page, edit: Locator, remove: Locator) {
  const editor = page.getByRole("dialog", { name: "Edit zone", exact: true });
  const description = editor.getByRole("textbox", {
    name: "Description",
    exact: true,
  });
  const confirmation = page.getByRole("dialog", {
    name: "Delete DNS zone?",
    exact: true,
  });
  const input = confirmation.getByRole("textbox", {
    name: /^Type .* to confirm$/,
  });
  const url = page.url();
  await edit.press("Enter");
  const saved = await description.inputValue();
  for (const action of ["Escape", "Cancel", "Close"]) {
    await expect(description).toHaveValue(saved);
    await description.fill("Unsaved description");
    await dismiss(page, editor, action);
    await expect(edit).toBeFocused();
    await remove.press("Enter");
    await expect(input).toHaveValue("");
    await input.fill("unsaved.test.");
    await dismiss(page, confirmation, action);
    await expect(remove).toBeFocused();
    await expect(page).toHaveURL(url);
    await edit.press("Enter");
  }
  await expect(description).toHaveValue(saved);
}

test("zone row and toolbar dialogs return focus to their openers", async ({
  page,
}) => {
  const { row, edit, remove } = await primaryZoneRow(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await checkCancelPaths(page, edit, remove);
  await page.keyboard.press("Escape");

  await row
    .getByRole("checkbox", { name: "Select row", exact: true })
    .press("Space");
  const actions = button(page, "Actions");
  for (const [command, title] of [
    ["Edit", "Edit zone"],
    ["Delete", "Delete DNS zone?"],
  ]) {
    await actions.press("Enter");
    await page
      .getByRole("menuitem", { name: command, exact: true })
      .press("Enter");
    const dialog = page.getByRole("dialog", { name: title, exact: true });
    await expect(dialog).toBeVisible();
    await dismiss(page, dialog, "Escape");
    await expect(actions).toBeFocused();
  }
});

test("zone detail dialogs restore focus and reset drafts on compact screens", async ({
  page,
}) => {
  const { row } = await primaryZoneRow(page);
  await row.locator(`a[href^="${path}/"]`).first().click();
  const actions = page.getByRole("group", {
    name: "DNS zone actions",
    exact: true,
  });
  await expect(actions).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await checkCancelPaths(
    page,
    button(actions, "Edit DNS zone"),
    button(actions, "Delete"),
  );
});
