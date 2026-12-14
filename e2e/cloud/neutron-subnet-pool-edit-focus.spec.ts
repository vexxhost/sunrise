import { expect, test } from "./fixtures";

const path = "/networking/subnet-pools";
test.use({ cloudReturnTo: path });

const actions = [
  {
    triggerName: "Add prefixes",
    title: "Add prefixes",
    submitName: "Add prefixes",
  },
  {
    triggerName: /^(Set|Change) address scope$/,
    title: "Change address scope",
    submitName: "Save address scope",
  },
];

for (const { triggerName, title, submitName } of actions) {
  test(`${title} restores focus when dismissed without saving`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const table = page.getByRole("table", {
      name: "subnet pools",
      exact: true,
    });
    const unavailable = page.getByText("Subnet pools are unavailable", {
      exact: true,
    });
    await expect(table.or(unavailable)).toBeVisible();
    test.skip(await unavailable.isVisible(), "Requires subnet pool support");

    const link = table
      .getByRole("row")
      .filter({ has: page.getByRole("cell", { name: "Owned", exact: true }) })
      .locator(`a[href^="${path}/"]`)
      .first();
    test.skip(!(await link.isVisible()), "Requires an owned subnet pool");
    await link.click();
    await expect(
      page.getByRole("heading", { name: "Pool details", exact: true }),
    ).toBeVisible();

    const trigger = page.getByRole("button", {
      name: triggerName,
      exact: true,
    });
    test.skip(!(await trigger.isVisible()), `Requires access to ${title}`);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const dialog = page.getByRole("dialog", { name: title, exact: true });
    const submit = dialog.getByRole("button", {
      name: submitName,
      exact: true,
    });
    const url = page.url();
    await trigger.focus();

    for (const dismiss of ["Escape", "Cancel", "Close"]) {
      await page.keyboard.press("Enter");
      await expect(dialog).toBeVisible();
      await expect(submit).toBeDisabled();
      if (title === "Add prefixes") {
        const prefixes = dialog.getByRole("textbox", {
          name: "Prefixes (one CIDR per line)",
          exact: true,
        });
        await expect(prefixes).toBeFocused();
        await expect(prefixes).toHaveValue("");
        await prefixes.fill("2001:db8::/129");
        await expect(submit).toBeDisabled();
      }
      if (dismiss === "Escape") {
        await page.keyboard.press("Escape");
      } else {
        await dialog
          .getByRole("button", { name: dismiss, exact: true })
          .press("Enter");
      }
      await expect(dialog).toBeHidden();
      await expect(trigger).toBeFocused();
      await expect(page).toHaveURL(url);
    }
  });
}
