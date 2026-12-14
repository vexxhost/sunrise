import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const path = "/networking/qos-policies";

test.use({ cloudReturnTo: path });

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

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const table = page.getByRole("table", { name: "QoS policies", exact: true });
  const unavailable = page.getByText("QoS policies are unavailable", {
    exact: true,
  });
  await expect(table.or(unavailable)).toBeVisible();
  test.skip(await unavailable.isVisible(), "Requires QoS support");
});

async function setCompactViewport(page: Page) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
}

async function openOwnedPolicy(page: Page) {
  const table = page.getByRole("table", { name: "QoS policies", exact: true });
  const link = table
    .getByRole("row")
    .filter({ has: page.getByRole("cell", { name: "Owned", exact: true }) })
    .locator(`a[href^="${path}/"]`)
    .first();
  test.skip(!(await link.isVisible()), "Requires an owned QoS policy");
  await link.click();
  await expect(
    page.getByRole("heading", { name: "Policy details", exact: true }),
  ).toBeVisible();
  await setCompactViewport(page);
}

for (const mode of ["Create", "Edit"] as const) {
  test(`${mode} QoS policy restores focus and discards a cancelled draft`, async ({
    page,
  }) => {
    if (mode === "Edit") await openOwnedPolicy(page);
    else await setCompactViewport(page);

    const title = `${mode} QoS policy`;
    const trigger = page.getByRole("button", {
      name: mode === "Edit" ? "Edit" : title,
      exact: true,
    });
    test.skip(
      !(await trigger.isVisible()),
      `Requires permission to ${mode.toLowerCase()} QoS policies`,
    );
    const dialog = page.getByRole("dialog", { name: title, exact: true });
    const name = dialog.getByRole("textbox", { name: "Name", exact: true });
    const description = dialog.getByRole("textbox", {
      name: "Description",
      exact: true,
    });
    const submit = dialog.getByRole("button", {
      name: mode === "Edit" ? "Save changes" : title,
      exact: true,
    });
    const url = page.url();
    await trigger.press("Enter");
    await expect(name).toBeFocused();
    const savedName = await name.inputValue();
    const savedDescription = await description.inputValue();

    for (const action of ["Escape", "Cancel", "Close"]) {
      await expect(name).toHaveValue(savedName);
      await expect(description).toHaveValue(savedDescription);
      await expect(submit).toBeDisabled();
      await name.fill(`${savedName.slice(0, 40)} discarded draft`);
      await description.fill("Discarded description");
      await dismiss(page, dialog, action);
      await expect(trigger).toBeFocused();
      await expect(page).toHaveURL(url);
      await page.keyboard.press("Enter");
      await expect(name).toBeFocused();
    }
    await expect(name).toHaveValue(savedName);
    await expect(description).toHaveValue(savedDescription);
  });
}

test("Delete QoS policy restores focus and clears the typed confirmation", async ({
  page,
}) => {
  await openOwnedPolicy(page);
  const trigger = page.getByRole("button", { name: "Delete", exact: true });
  test.skip(!(await trigger.isVisible()), "Requires a deletable QoS policy");
  const dialog = page.getByRole("dialog", {
    name: "Delete QoS policy?",
    exact: true,
  });
  const confirmation = dialog.getByRole("textbox", {
    name: "Policy name",
    exact: true,
  });
  const submit = dialog.getByRole("button", {
    name: "Delete QoS policy",
    exact: true,
  });
  const url = page.url();

  for (const action of ["Escape", "Cancel", "Close"]) {
    await trigger.press("Enter");
    await expect(confirmation).toBeFocused();
    await expect(confirmation).toHaveValue("");
    await expect(submit).toBeDisabled();
    await confirmation.fill("Discarded confirmation");
    await dismiss(page, dialog, action);
    await expect(trigger).toBeFocused();
    await expect(page).toHaveURL(url);
  }
});
