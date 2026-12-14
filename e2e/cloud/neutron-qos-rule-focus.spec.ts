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

  const link = table
    .getByRole("row")
    .filter({ has: page.getByRole("cell", { name: "Owned", exact: true }) })
    .locator(`a[href^="${path}/"]`)
    .first();
  test.skip(!(await link.isVisible()), "Requires an owned QoS policy");
  await link.click();
  await expect(
    page.getByRole("region", { name: "Rules", exact: true }),
  ).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("Add QoS rule restores focus and discards a cancelled draft", async ({
  page,
}) => {
  const rules = page.getByRole("region", { name: "Rules", exact: true });
  const trigger = rules.getByRole("button", { name: "Add rule", exact: true });
  test.skip(
    !(await trigger.isVisible()),
    "Requires permission and support for adding QoS rules",
  );
  const dialog = page.getByRole("dialog", {
    name: "Add QoS rule",
    exact: true,
  });
  const type = dialog.getByRole("combobox", { name: "Rule type", exact: true });
  const url = page.url();

  for (const action of ["Escape", "Cancel", "Close"]) {
    await trigger.press("Enter");
    await expect(type).toBeFocused();
    const rate = dialog.getByRole("spinbutton", { name: /rate \(kbps\)$/ });
    const mark = dialog.getByRole("combobox", {
      name: "DSCP value",
      exact: true,
    });
    if (await rate.isVisible()) {
      await expect(rate).toHaveValue("");
      await rate.fill("1000");
    } else {
      await expect(mark).toHaveText("Select DSCP value");
      await mark.click();
      const option = page.getByRole("option").first();
      const value = await option.innerText();
      await option.click();
      await expect(mark).toHaveText(value);
    }
    await dismiss(page, dialog, action);
    await expect(trigger).toBeFocused();
    await expect(page).toHaveURL(url);
  }
});

for (const mode of ["Edit", "Delete"]) {
  test(`${mode} QoS rule restores focus to that rule on dismissal`, async ({
    page,
  }) => {
    const rules = page.getByRole("region", { name: "Rules", exact: true });
    const trigger = rules
      .getByRole("button", { name: new RegExp(`^${mode} .+ rule$`) })
      .first();
    test.skip(
      !(await trigger.isVisible()),
      `Requires permission and support to ${mode.toLowerCase()} a QoS rule`,
    );
    const dialog = page.getByRole("dialog", {
      name: mode === "Delete" ? "Delete QoS rule?" : "Edit QoS rule",
      exact: true,
    });
    const url = page.url();
    if (mode === "Delete") {
      const edit = rules
        .getByRole("button", { name: /^Edit .+ rule$/ })
        .first();
      if (await edit.isVisible()) {
        await edit.press("Enter");
        const editor = page.getByRole("dialog", {
          name: "Edit QoS rule",
          exact: true,
        });
        await expect(editor).toBeVisible();
        await dismiss(page, editor, "Cancel");
        await expect(edit).toBeFocused();
      }
    }

    for (const action of ["Escape", "Cancel", "Close"]) {
      await trigger.press("Enter");
      await expect(dialog).toBeVisible();
      if (mode === "Delete") {
        await expect(
          dialog.getByRole("button", { name: "Cancel", exact: true }),
        ).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(
          dialog.getByRole("button", { name: "Delete rule", exact: true }),
        ).toBeFocused();
      }
      await dismiss(page, dialog, action);
      await expect(trigger).toBeFocused();
      await expect(page).toHaveURL(url);
    }
  });
}
