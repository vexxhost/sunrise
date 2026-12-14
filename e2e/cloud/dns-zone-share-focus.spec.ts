import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const path = "/dns/zones";
const shares = (page: Page) =>
  page.getByRole("region", { name: "Zone shares", exact: true });
const button = (parent: Locator, name: string) =>
  parent.getByRole("button", { name, exact: true });

test.use({ cloudReturnTo: path });

test.beforeEach(async ({ page }) => {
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
  const active = table
    .getByRole("row")
    .filter({
      has: page
        .getByRole("button", { name: /^Edit / })
        .and(page.locator(":enabled")),
    });
  const link = active.locator(`a[href^="${path}/"]`).first();
  test.skip(!(await link.isVisible()), "Requires an active primary zone");
  await link.click();
  await expect(
    page.getByRole("group", { name: "DNS zone actions", exact: true }),
  ).toBeVisible();
  test.skip(!(await shares(page).isVisible()), "Requires zone sharing support");
  await expect(
    shares(page).getByText("Loading zone shares...", { exact: true }),
  ).toBeHidden();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
});

async function dismiss(page: Page, dialog: Locator, action: string) {
  if (action === "Escape") await page.keyboard.press("Escape");
  else await button(dialog, action).press("Enter");
  await expect(dialog).toBeHidden();
}

test("Share zone returns focus and discards a cancelled target", async ({
  page,
}) => {
  const trigger = button(shares(page), "Share zone");
  test.skip(await trigger.isDisabled(), "Requires an available shares list");
  const dialog = page.getByRole("dialog", {
    name: "Share DNS zone",
    exact: true,
  });
  const select = dialog.getByRole("combobox", {
    name: "Target project",
    exact: true,
  });
  const input = dialog.getByRole("textbox", {
    name: "Target project ID",
    exact: true,
  });
  const url = page.url();
  for (const action of ["Escape", "Cancel", "Close"]) {
    await trigger.press("Enter");
    await expect(select.or(input)).toBeVisible();
    if (await select.isVisible()) {
      await expect(select).toHaveText("Select a project");
      await select.click();
      await page
        .getByRole("option", { name: "Enter project ID", exact: true })
        .click();
    }
    await expect(input).toHaveValue("");
    await input.fill("00000000000040008000000000000001");
    await dismiss(page, dialog, action);
    await expect(trigger).toBeFocused();
    await expect(page).toHaveURL(url);
  }
});

test("Revoke share returns focus to the selected row when dismissed", async ({
  page,
}) => {
  const trigger = shares(page)
    .getByRole("button", { name: /^Revoke share for / })
    .first();
  test.skip(!(await trigger.isVisible()), "Requires an existing zone share");
  const dialog = page.getByRole("dialog", {
    name: "Revoke zone share?",
    exact: true,
  });
  for (const action of ["Escape", "Cancel", "Close"]) {
    await trigger.press("Enter");
    await expect(button(dialog, "Revoke share")).toBeEnabled();
    await dismiss(page, dialog, action);
    await expect(trigger).toBeFocused();
  }
});
