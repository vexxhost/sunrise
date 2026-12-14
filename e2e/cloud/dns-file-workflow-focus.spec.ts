import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const actions = ["Escape", "Cancel", "Close"];

async function dismiss(page: Page, dialog: Locator, action: string) {
  if (action === "Escape") await page.keyboard.press("Escape");
  else
    await dialog
      .getByRole("button", { name: action, exact: true })
      .press("Enter");
  await expect(dialog).toBeHidden();
}

function unavailable(page: Page) {
  return page.getByRole("heading", {
    name: "Designate service is unavailable",
    exact: true,
  });
}

test.describe("Zone Imports", () => {
  test.use({ cloudReturnTo: "/dns/imports" });

  test.beforeEach(async ({ page }) => {
    const table = page.getByRole("table");
    await expect(table.or(unavailable(page))).toBeVisible();
    test.skip(await unavailable(page).isVisible(), "Requires Designate");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
  });

  test("discards an unsent zone file and restores focus", async ({ page }) => {
    const trigger = page.getByRole("button", {
      name: "Import zone",
      exact: true,
    });
    const dialog = page.getByRole("dialog", {
      name: "Import zone",
      exact: true,
    });
    const contents = dialog.getByRole("textbox", {
      name: "Zone file contents",
      exact: true,
    });
    for (const action of actions) {
      await trigger.press("Enter");
      await expect(contents).toHaveValue("");
      await contents.fill("$ORIGIN draft.example.test.");
      await dismiss(page, dialog, action);
      await expect(trigger).toBeFocused();
    }
  });

  test("dismissing history removal focuses the original row action", async ({
    page,
  }) => {
    const trigger = page
      .getByRole("button", { name: /^Remove import entry / })
      .first();
    test.skip(
      !(await trigger.isVisible()),
      "Requires a completed or failed import",
    );
    const dialog = page.getByRole("dialog", {
      name: "Remove import history entry?",
      exact: true,
    });
    for (const action of actions) {
      await trigger.press("Enter");
      await expect(dialog).toBeVisible();
      await dismiss(page, dialog, action);
      await expect(trigger).toBeFocused();
    }
  });
});

test.describe("DNS zone creation", () => {
  test.use({ cloudReturnTo: "/dns/zones" });

  test("dismissing creation restores focus and resets the zone name", async ({
    page,
  }) => {
    const trigger = page.getByRole("button", {
      name: "Create zone",
      exact: true,
    });
    await expect(trigger.or(unavailable(page))).toBeVisible();
    test.skip(await unavailable(page).isVisible(), "Requires Designate");
    const dialog = page.getByRole("dialog", {
      name: "Create DNS zone",
      exact: true,
    });
    const name = dialog.getByRole("textbox", {
      name: "Zone name",
      exact: true,
    });
    for (const action of actions) {
      await trigger.press("Enter");
      await expect(name).toHaveValue("");
      await name.fill("draft.example.test.");
      await dismiss(page, dialog, action);
      await expect(trigger).toBeFocused();
    }
  });
});

test.describe("Floating IP DNS creation", () => {
  test.use({ cloudReturnTo: "/networking/floating-ips" });

  test("discards a record draft and restores focus on dismissal", async ({
    page,
  }) => {
    const table = page.getByRole("table", { name: /^floating IPs$/i });
    await expect(table).toBeVisible();
    const link = table
      .locator('tbody a[href^="/networking/floating-ips/"]')
      .first();
    test.skip(
      !(await link.isVisible()),
      "Requires a floating IP in this project",
    );
    await link.click();
    await expect(
      page.getByRole("heading", { name: "Address details", exact: true }),
    ).toBeVisible();
    const trigger = page.getByRole("button", {
      name: "Create DNS record",
      exact: true,
    });
    test.skip(
      !(await trigger.isVisible()),
      "Requires DNS for this floating IP",
    );
    const dialog = page.getByRole("dialog", {
      name: "Create DNS record",
      exact: true,
    });
    const name = dialog.getByRole("textbox", { name: "Name", exact: true });
    for (const action of actions) {
      await trigger.press("Enter");
      await expect(name).toHaveValue("");
      await name.fill("unsaved-record");
      await dismiss(page, dialog, action);
      await expect(trigger).toBeFocused();
    }
  });
});
