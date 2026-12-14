import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const path = "/networking/floating-ips";

test.use({ cloudReturnTo: path });

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const table = page.getByRole("table", { name: /^floating IPs$/i });
  await expect(table).toBeVisible();
  const link = table.locator(`tbody a[href^="${path}/"]`).first();
  test.skip(
    !(await link.isVisible()),
    "Requires a floating IP in this project",
  );
  await link.click();
  await expect(
    page.getByRole("heading", { name: "Address details", exact: true }),
  ).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
});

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

test("Edit floating IP restores focus and discards a cancelled description", async ({
  page,
}) => {
  const trigger = page.getByRole("button", {
    name: "Edit floating IP",
    exact: true,
  });
  test.skip(!(await trigger.isVisible()), "Requires an owned floating IP");
  const dialog = page.getByRole("dialog", {
    name: "Edit floating IP",
    exact: true,
  });
  const description = dialog.getByRole("textbox", {
    name: "Description",
    exact: true,
  });
  const url = page.url();
  await trigger.press("Enter");
  const saved = await description.inputValue();
  for (const action of ["Escape", "Cancel", "Close"]) {
    await expect(description).toHaveValue(saved);
    await description.fill(`${saved} (unsaved draft)`);
    await dismiss(page, dialog, action);
    await expect(trigger).toBeFocused();
    await expect(page).toHaveURL(url);
    await page.keyboard.press("Enter");
  }
  await expect(description).toHaveValue(saved);
});

test("Release floating IP returns focus without navigating on dismissal", async ({
  page,
}) => {
  const trigger = page.getByRole("button", { name: "Release", exact: true });
  test.skip(!(await trigger.isVisible()), "Requires an owned floating IP");
  await expect(trigger).not.toHaveAttribute(
    "title",
    /Wait until port forwarding/,
  );
  test.skip(
    await trigger.isDisabled(),
    "Requires a floating IP without forwarding rules",
  );
  const dialog = page.getByRole("dialog", {
    name: "Release floating IP?",
    exact: true,
  });
  const url = page.url();
  for (const action of ["Escape", "Cancel", "Close"]) {
    await trigger.press("Enter");
    await expect(
      dialog.getByRole("button", { name: "Release address", exact: true }),
    ).toBeVisible();
    await dismiss(page, dialog, action);
    await expect(trigger).toBeFocused();
    await expect(page).toHaveURL(url);
  }
});
