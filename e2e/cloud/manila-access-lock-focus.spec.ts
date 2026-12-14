import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const button = (parent: Page | Locator, name: string) =>
  parent.getByRole("button", { name, exact: true });
const dialog = (page: Page, name: string) =>
  page.getByRole("dialog", { name, exact: true });

async function dismiss(page: Page, modal: Locator, action: string) {
  if (action === "Escape") await page.keyboard.press("Escape");
  else await button(modal, action).press("Enter");
  await expect(modal).toBeHidden();
}

test.use({ cloudReturnTo: "/shared-file-systems/shares" });

test.beforeEach(async ({ page }) => {
  const list = page.getByRole("region", { name: "Shares list", exact: true });
  await expect(list).toBeVisible();
  const link = list
    .getByRole("row")
    .filter({ has: page.getByRole("cell", { name: "Available", exact: true }) })
    .locator('a[href^="/shared-file-systems/shares/"]')
    .first();
  test.skip(!(await link.isVisible()), "Requires an available Manila share");
  await link.click();
  await expect(
    page.getByRole("heading", { name: "Access rules", exact: true }),
  ).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("closing Grant access discards the draft and restores focus", async ({
  page,
}) => {
  const trigger = button(page, "Grant access");
  const modal = dialog(page, "Grant share access");
  const client = modal.getByRole("textbox", { name: "Client", exact: true });
  for (const action of ["Escape", "Cancel", "Close"]) {
    await trigger.press("Enter");
    await expect(client).toHaveValue("");
    await client.fill("192.0.2.15");
    await dismiss(page, modal, action);
    await expect(trigger).toBeFocused();
  }
});

test("dismissing Revoke access focuses its row", async ({ page }) => {
  const rules = page.getByRole("region", { name: "Access rules", exact: true });
  const trigger = button(rules, "Revoke access").first();
  const empty = rules.getByText(/^No access rules\./);
  const unavailable = rules.getByText(
    "Access rules are unavailable for the current role.",
    { exact: true },
  );
  await expect(trigger.or(empty).or(unavailable)).toBeVisible();
  test.skip(!(await trigger.isVisible()), "Requires an existing access rule");
  await trigger.press("Enter");
  const modal = dialog(page, "Revoke share access");
  await expect(modal).toBeVisible();
  await dismiss(page, modal, "Escape");
  await expect(trigger).toBeFocused();
});

test("closing Add deletion lock discards the reason and restores focus", async ({
  page,
}) => {
  const trigger = button(page, "Add deletion lock");
  test.skip(!(await trigger.isVisible()), "Requires Manila deletion locks");
  await expect(trigger).toBeEnabled();
  const modal = dialog(page, "Add deletion lock");
  const reason = modal.getByRole("textbox", {
    name: "Reason (optional)",
    exact: true,
  });
  for (const action of ["Escape", "Cancel", "Close"]) {
    await trigger.press("Enter");
    await expect(reason).toHaveValue("");
    await reason.fill("Unsaved retention note");
    await dismiss(page, modal, action);
    await expect(trigger).toBeFocused();
  }
});

test("dismissing Remove deletion lock focuses its row", async ({ page }) => {
  test.skip(
    !(await button(page, "Add deletion lock").isVisible()),
    "Requires Manila deletion locks",
  );
  const trigger = button(page, "Remove deletion lock").first();
  const empty = page.getByText("No deletion locks in this project.", {
    exact: true,
  });
  const unavailable = page.getByText("Could not load deletion locks.", {
    exact: true,
  });
  await expect(trigger.or(empty).or(unavailable)).toBeVisible();
  test.skip(!(await trigger.isVisible()), "Requires an existing lock");
  await trigger.press("Enter");
  const modal = dialog(page, "Remove deletion lock");
  await expect(modal).toBeVisible();
  await dismiss(page, modal, "Escape");
  await expect(trigger).toBeFocused();
});
