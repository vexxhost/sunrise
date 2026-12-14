import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const path = "/networking/address-groups";

async function dismiss(page: Page, dialog: Locator, action: string) {
  if (action === "Escape") {
    await page.keyboard.press("Escape");
  } else {
    await dialog
      .getByRole("button", { name: action, exact: true })
      .press("Enter");
  }
  await expect(dialog).toBeHidden();
}

test.describe("Address group detail actions", () => {
  test.use({ cloudReturnTo: path });

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const table = page.getByRole("table", {
      name: "address groups",
      exact: true,
    });
    const unavailable = page.getByText("address groups are unavailable");
    await expect(table.or(unavailable)).toBeVisible();
    test.skip(await unavailable.isVisible(), "Requires address group support");

    const link = table
      .getByRole("row")
      .filter({ has: page.getByRole("cell", { name: "Owned", exact: true }) })
      .locator(`a[href^="${path}/"]`)
      .first();
    test.skip(!(await link.isVisible()), "Requires an owned address group");
    await link.click();
    await expect(
      page.getByRole("heading", { name: "Addresses", exact: true }),
    ).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
  });

  test("adding addresses restores focus and discards a cancelled draft", async ({
    page,
  }) => {
    const trigger = page.getByRole("button", {
      name: "Add addresses",
      exact: true,
    });
    test.skip(
      !(await trigger.isVisible()),
      "Requires permission to add addresses",
    );
    const dialog = page.getByRole("dialog", {
      name: "Add addresses",
      exact: true,
    });
    const input = dialog.getByRole("textbox", { name: "IPv4 and IPv6 CIDRs" });
    const url = page.url();

    for (const action of ["Escape", "Cancel", "Close"]) {
      await trigger.press("Enter");
      await expect(input).toBeFocused();
      await expect(input).toHaveValue("");
      await input.fill("192.0.2.10/32\n2001:db8::1/128");
      await dismiss(page, dialog, action);
      await expect(trigger).toBeFocused();
      await expect(page).toHaveURL(url);
    }
  });

  test("cancelling removal restores focus to that address's control", async ({
    page,
  }) => {
    const trigger = page
      .getByRole("region", { name: "Addresses", exact: true })
      .getByRole("button", { name: /^Remove / })
      .first();
    test.skip(!(await trigger.isVisible()), "Requires a removable address");
    const dialog = page.getByRole("dialog", {
      name: "Remove address?",
      exact: true,
    });
    const url = page.url();

    for (const action of ["Escape", "Cancel", "Close"]) {
      await trigger.press("Enter");
      await expect(dialog).toBeVisible();
      await dismiss(page, dialog, action);
      await expect(trigger).toBeFocused();
      await expect(page).toHaveURL(url);
    }
  });

  test("cancelling group deletion restores focus to Delete", async ({
    page,
  }) => {
    const trigger = page.getByRole("button", { name: "Delete", exact: true });
    test.skip(
      !(await trigger.isVisible()),
      "Requires a deletable address group",
    );
    const dialog = page.getByRole("dialog", {
      name: "Delete address group?",
      exact: true,
    });
    const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
    const url = page.url();
    await trigger.focus();

    for (const action of ["Escape", "Cancel", "Close"]) {
      await page.keyboard.press("Enter");
      await expect(cancel).toBeFocused();
      await dismiss(page, dialog, action);
      await expect(trigger).toBeFocused();
      await expect(page).toHaveURL(url);
    }
  });
});
