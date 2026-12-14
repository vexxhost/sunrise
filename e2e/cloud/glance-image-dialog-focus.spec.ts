import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const path = "/compute/images";
const button = (parent: Page | Locator, name: string) =>
  parent.getByRole("button", { name, exact: true });

async function dismiss(page: Page, dialog: Locator, action: string) {
  if (action === "Escape") await page.keyboard.press("Escape");
  else await button(dialog, action).press("Enter");
  await expect(dialog).toBeHidden();
}

test.use({ cloudReturnTo: path });

test("closing Upload image discards a draft and restores focus", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const trigger = button(page, "Upload image");
  const dialog = page.getByRole("dialog", {
    name: "Upload image",
    exact: true,
  });
  const name = dialog.getByRole("textbox", { name: "Name", exact: true });
  for (const action of ["Escape", "Cancel", "Close"]) {
    await trigger.press("Enter");
    await expect(name).toHaveValue("");
    await name.fill("unsaved-image-draft");
    await dismiss(page, dialog, action);
    await expect(trigger).toBeFocused();
  }

  await page.goto(`${path}?create=image&ownership=project`);
  await expect(name).toHaveValue("");
  await dismiss(page, dialog, "Escape");
  await expect(page).toHaveURL(
    (url) => url.pathname === path && url.search === "?ownership=project",
  );
  await expect(
    page.getByRole("region", { name: "Images list", exact: true }),
  ).toBeFocused();
});

test("returns from image editing to the Actions toolbar", async ({ page }) => {
  await page.goto(`${path}?ownership=project`);
  const list = page.getByRole("region", { name: "Images list", exact: true });
  await expect(list).toBeVisible();
  const checkbox = list.getByRole("checkbox", { name: "Select row" }).first();
  test.skip(!(await checkbox.isVisible()), "Requires a project-owned image");
  await checkbox.press("Space");
  const actions = button(list, "Actions");
  await actions.press("Enter");
  const edit = page.getByRole("menuitem", { name: "Edit", exact: true });
  await expect(edit).toBeVisible();
  test.skip(await edit.isDisabled(), "Requires an editable image");
  await edit.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Edit image", exact: true });
  await dialog
    .getByRole("textbox", { name: "Name", exact: true })
    .fill("unsaved-image-edit");
  await dismiss(page, dialog, "Escape");
  await expect(actions).toBeFocused();
});

test("dismissing a membership response returns to its opener", async ({
  page,
}) => {
  await page.goto(`${path}/incoming-shares`);
  const table = page.getByRole("table", {
    name: "Incoming image shares",
    exact: true,
  });
  await expect(table).toBeVisible();
  await expect(
    table.getByText("Loading incoming shares.", { exact: true }),
  ).toBeHidden();
  const link = table.getByRole("link").first();
  test.skip(!(await link.isVisible()), "Requires an incoming image share");
  await link.click();
  const heading = page.getByRole("heading", {
    name: "Shared with this project",
    exact: true,
  });
  await expect(heading).toBeVisible();
  const accept = button(page, "Accept image");
  const command = (await accept.isVisible()) ? "Accept image" : "Decline image";
  const trigger = button(page, command);
  const dialog = page.getByRole("dialog", { name: command, exact: true });
  for (const action of ["Escape", "Cancel", "Close"]) {
    await trigger.press("Enter");
    await expect(dialog).toBeVisible();
    await dismiss(page, dialog, action);
    await expect(trigger).toBeFocused();
  }
});
