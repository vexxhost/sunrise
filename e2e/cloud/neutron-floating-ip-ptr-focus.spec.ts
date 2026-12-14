import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const path = "/networking/floating-ips";
const reverseDns = (page: Page) =>
  page.getByRole("region", { name: "Reverse DNS", exact: true });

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
  test.skip(
    !(await reverseDns(page).isVisible()),
    "Requires Reverse DNS for this floating IP",
  );
  await expect(
    reverseDns(page).getByText("Checking reverse DNS...", { exact: true }),
  ).toBeHidden();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
});

async function dismiss(page: Page, dialog: Locator, action: string) {
  if (action === "Escape") await page.keyboard.press("Escape");
  else
    await dialog
      .getByRole("button", { name: action, exact: true })
      .press("Enter");
  await expect(dialog).toBeHidden();
}

test("Set or Edit PTR restores focus and discards a cancelled draft", async ({
  page,
}) => {
  const trigger = reverseDns(page).getByRole("button", {
    name: /^(Set|Edit) PTR$/,
  });
  test.skip(!(await trigger.isVisible()), "Requires an editable PTR");
  const dialog = page.getByRole("dialog", { name: /^(Set|Edit) PTR$/ });
  const target = dialog.getByRole("textbox", {
    name: "PTR target",
    exact: true,
  });
  const ttl = dialog.getByRole("spinbutton", {
    name: "TTL (seconds)",
    exact: true,
  });
  await trigger.press("Enter");
  const savedName = await target.inputValue();
  const savedTtl = await ttl.inputValue();
  for (const action of ["Escape", "Cancel", "Close"]) {
    await expect(target).toHaveValue(savedName);
    await expect(ttl).toHaveValue(savedTtl);
    await target.fill("unsaved-ptr.example.test.");
    await ttl.fill("600");
    await dismiss(page, dialog, action);
    await expect(trigger).toBeFocused();
    await page.keyboard.press("Enter");
  }
  await expect(target).toHaveValue(savedName);
  await expect(ttl).toHaveValue(savedTtl);
});

test("Clear PTR returns focus to Clear on dismissal", async ({ page }) => {
  const trigger = reverseDns(page).getByRole("button", {
    name: "Clear PTR",
    exact: true,
  });
  test.skip(
    !(await trigger.isVisible()),
    "Requires an editable, configured PTR",
  );
  const dialog = page.getByRole("dialog", { name: "Clear PTR", exact: true });
  const url = page.url();
  for (const action of ["Escape", "Cancel", "Close"]) {
    await trigger.press("Enter");
    await expect(
      dialog.getByRole("button", { name: "Clear PTR", exact: true }),
    ).toBeEnabled();
    await dismiss(page, dialog, action);
    await expect(trigger).toBeFocused();
    await expect(page).toHaveURL(url);
  }
});
