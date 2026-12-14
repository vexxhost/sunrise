import { expect, test } from "./fixtures";

for (const { resource, slug } of [
  { resource: "subnet pool", slug: "subnet-pools" },
  { resource: "address scope", slug: "address-scopes" },
]) {
  test.describe(`Create ${resource}`, () => {
    test.use({ cloudReturnTo: `/networking/${slug}` });

    test("restores keyboard focus and clears the IPv6 draft on reopen", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const label = `Create ${resource}`;
      const trigger = page.getByRole("button", { name: label, exact: true });
      const unavailable = page.getByText(`${resource}s are unavailable`, {
        exact: false,
      });
      const table = page.getByRole("table", {
        name: `${resource}s`,
        exact: true,
      });
      await expect(table.or(unavailable)).toBeVisible();
      test.skip(
        !(await trigger.isVisible()),
        `Requires ${resource} support and a project role that can create it`,
      );

      const dialog = page.getByRole("dialog", { name: label, exact: true });
      const name = dialog.getByRole("textbox", { name: "Name", exact: true });
      const family = dialog.getByRole("combobox", { name: "IP version" });
      const prefixes = dialog.getByRole("textbox", {
        name: "Prefixes (one CIDR per line)",
        exact: true,
      });
      async function expectFreshDraft() {
        await expect(name).toBeFocused();
        await expect(name).toHaveValue("");
        if (slug === "subnet-pools") {
          await expect(family).toHaveText("IPv4");
          await expect(prefixes).toHaveValue("");
        } else {
          await expect(
            dialog.getByRole("radio", { name: "IPv4" }),
          ).toBeChecked();
        }
      }

      await trigger.focus();
      for (const action of ["Escape", "Cancel", "Close"]) {
        await page.keyboard.press("Enter");
        await expectFreshDraft();
        await name.fill("Discarded draft");
        if (slug === "subnet-pools") {
          await family.press("Enter");
          await page.getByRole("option", { name: "IPv6", exact: true }).click();
          await prefixes.fill("2001:db8:40::/48");
        } else {
          await dialog.getByRole("radio", { name: "IPv6" }).click();
        }

        if (action === "Escape") {
          await page.keyboard.press("Escape");
        } else {
          await dialog
            .getByRole("button", { name: action, exact: true })
            .press("Enter");
        }
        await expect(dialog).toBeHidden();
        await expect(trigger).toBeFocused();
      }

      await page.keyboard.press("Enter");
      await expectFreshDraft();
    });
  });
}
