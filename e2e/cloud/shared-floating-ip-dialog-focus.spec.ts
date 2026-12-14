import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const cases = [
  { path: "/compute/instances", tableName: "instances", instance: true },
  {
    path: "/networking/load-balancers",
    tableName: "load balancers",
    instance: false,
  },
] as const;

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

for (const { path, tableName, instance } of cases) {
  test.describe(`Floating IPs on ${tableName}`, () => {
    test.use({ cloudReturnTo: path });
    const controls = (page: Page) =>
      page.getByRole(instance ? "region" : "group", {
        name: "Floating IPs",
        exact: true,
      });

    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const table = page.getByRole("table", { name: tableName, exact: true });
      const unavailable = page.getByText(/^Load balancers are unavailable/i);
      await expect(table.or(unavailable)).toBeVisible();
      test.skip(await unavailable.isVisible(), "Requires the cloud service");
      const link = table.locator(`tbody a[href^="${path}/"]`).first();
      test.skip(
        !(await link.isVisible()),
        `Requires a project with ${tableName}`,
      );
      await link.click();
      if (instance) {
        await page
          .getByRole("tab", { name: "Interfaces", exact: true })
          .click();
        await expect(controls(page)).toBeVisible();
      } else {
        await expect(
          page.getByRole("heading", { name: "Virtual IP", exact: true }),
        ).toBeVisible();
      }
      await expect(
        controls(page).getByText(/^(Loading Floating IPs\.\.\.|Loading)$/),
      ).toBeHidden();
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ reducedMotion: "reduce" });
    });

    test("cancelling association restores focus to Associate", async ({
      page,
    }) => {
      const trigger = controls(page).getByRole("button", {
        name: "Associate Floating IP",
        exact: true,
      });
      test.skip(
        !(await trigger.isVisible()) || (await trigger.isDisabled()),
        "Requires an eligible fixed IP",
      );
      const dialog = page.getByRole("dialog", {
        name: "Associate Floating IP",
        exact: true,
      });
      const source = dialog.getByRole("combobox", {
        name: "Floating IP address or pool",
        exact: true,
      });
      const url = page.url();
      for (const action of ["Escape", "Cancel", "Close"]) {
        await trigger.press("Enter");
        await expect(source).toHaveText("Select an address or pool");
        await dismiss(page, dialog, action);
        await expect(trigger).toBeFocused();
        await expect(page).toHaveURL(url);
      }
    });

    test("cancelling disassociation returns focus and discards the release choice", async ({
      page,
    }) => {
      const trigger = controls(page)
        .getByRole("button", { name: /^Disassociate / })
        .first();
      test.skip(
        !(await trigger.isVisible()) || (await trigger.isDisabled()),
        "Requires a manageable association",
      );
      const dialog = page.getByRole("dialog", {
        name: "Disassociate Floating IP?",
        exact: true,
      });
      const release = dialog.getByRole("checkbox", {
        name: "Also release this Floating IP",
        exact: true,
      });
      const url = page.url();
      for (const action of ["Escape", "Cancel", "Close"]) {
        await trigger.press("Enter");
        await expect(release).not.toBeChecked();
        await release.press("Space");
        await expect(release).toBeChecked();
        await dismiss(page, dialog, action);
        await expect(trigger).toBeFocused();
        await expect(page).toHaveURL(url);
      }
    });
  });
}
