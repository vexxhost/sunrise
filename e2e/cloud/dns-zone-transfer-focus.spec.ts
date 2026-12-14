import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const zones = "/dns/zones";
const transfers = "/dns/transfers";
const dismissalActions = ["Escape", "Cancel", "Close"];

async function dismiss(page: Page, dialog: Locator, action: string) {
  if (action === "Escape") await page.keyboard.press("Escape");
  else
    await dialog
      .getByRole("button", { name: action, exact: true })
      .press("Enter");
  await expect(dialog).toBeHidden();
}

function designateUnavailable(page: Page) {
  return page.getByRole("heading", {
    name: "Designate service is unavailable",
    exact: true,
  });
}

test.describe("Transfer ownership on zone details", () => {
  test.use({ cloudReturnTo: zones });

  test("restores focus and clears the cancelled target", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const table = page
      .getByRole("region", { name: "DNS zones list", exact: true })
      .getByRole("table");
    const unavailable = designateUnavailable(page);
    await expect(table.or(unavailable)).toBeVisible();
    test.skip(await unavailable.isVisible(), "Requires Designate");
    const row = table
      .getByRole("row")
      .filter({
        has: page
          .getByRole("button", { name: /^Edit / })
          .and(page.locator(":enabled")),
      });
    const link = row.locator(`a[href^="${zones}/"]`).first();
    test.skip(!(await link.isVisible()), "Requires an active primary zone");
    await link.click();
    const trigger = page.getByRole("button", {
      name: "Transfer ownership",
      exact: true,
    });
    await expect(trigger).toBeEnabled();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const dialog = page.getByRole("dialog", {
      name: "Start zone transfer",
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
    for (const action of dismissalActions) {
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
    }
  });
});

test.describe("Zone Transfers list", () => {
  test.use({ cloudReturnTo: transfers });

  test.beforeEach(async ({ page }) => {
    const table = page.getByRole("table", {
      name: "Pending zone transfers",
      exact: true,
    });
    const empty = page.getByText("No pending transfers.", { exact: true });
    const unavailable = designateUnavailable(page);
    await expect(table.or(empty).or(unavailable)).toBeVisible();
    test.skip(
      !(await table.isVisible()),
      "Requires pending Designate transfers",
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
  });

  test("dismissing cancellation restores focus to the outgoing transfer", async ({
    page,
  }) => {
    const trigger = page
      .getByRole("button", { name: "Cancel transfer", exact: true })
      .first();
    test.skip(!(await trigger.isVisible()), "Requires an outgoing transfer");
    const dialog = page.getByRole("dialog", {
      name: "Cancel transfer request?",
      exact: true,
    });
    for (const action of dismissalActions) {
      await trigger.press("Enter");
      await expect(dialog).toBeVisible();
      await dismiss(page, dialog, action);
      await expect(trigger).toBeFocused();
    }
  });

  test("dismissing acceptance clears the key and restores focus", async ({
    page,
  }) => {
    const trigger = page
      .getByRole("button", { name: "Accept transfer", exact: true })
      .first();
    test.skip(!(await trigger.isVisible()), "Requires an incoming transfer");
    const dialog = page.getByRole("dialog", {
      name: "Accept zone ownership?",
      exact: true,
    });
    const input = dialog.getByLabel("Transfer key", { exact: true });
    for (const action of dismissalActions) {
      await trigger.press("Enter");
      await expect(input).toHaveValue("");
      await input.fill("draft-only-key");
      await dismiss(page, dialog, action);
      await expect(trigger).toBeFocused();
    }
  });
});
