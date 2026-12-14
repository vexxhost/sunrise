import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const cases = [
  {
    catalog: "networks",
    region: "Network sharing",
    grant: "Share network",
    revoke: "Revoke network sharing",
    menu: false,
  },
  {
    catalog: "networks",
    region: "Gateway access",
    grant: "Grant gateway access",
    revoke: "Revoke gateway access",
    menu: false,
  },
  {
    catalog: "address-groups",
    region: "Address group sharing",
    grant: "Share address group",
    revoke: "Revoke address group sharing",
    menu: true,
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

for (const { catalog, region, grant, revoke, menu } of cases) {
  test.describe(region, () => {
    const path = `/networking/${catalog}`;
    test.use({ cloudReturnTo: path });

    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const table = page.getByRole("table", {
        name: catalog.replaceAll("-", " "),
        exact: true,
      });
      const unavailable = page.getByText("Address groups are unavailable", {
        exact: true,
      });
      await expect(table.or(unavailable)).toBeVisible();
      test.skip(
        await unavailable.isVisible(),
        "Requires address group support",
      );
      const rows = table.getByRole("row");
      const link = (
        menu
          ? rows.filter({
              has: page.getByRole("cell", { name: "Owned", exact: true }),
            })
          : rows
      )
        .locator(`a[href^="${path}/"]`)
        .first();
      test.skip(!(await link.isVisible()), "Requires an owned resource");
      await link.click();
      await expect(
        page.getByRole("heading", {
          name: menu ? "Metadata" : "Network details",
          exact: true,
        }),
      ).toBeVisible();
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ reducedMotion: "reduce" });
    });

    test("dismissing the grant dialog returns focus and discards the project draft", async ({
      page,
    }) => {
      const sharing = page.getByRole("region", { name: region, exact: true });
      const trigger = sharing.getByRole("button", { name: grant, exact: true });
      test.skip(
        !(await trigger.isVisible()),
        "Requires permission to grant access here",
      );
      await expect(trigger).toBeEnabled();
      const dialog = page.getByRole("dialog", { name: grant, exact: true });
      const picker = dialog.getByRole("combobox", {
        name: "Target project",
        exact: true,
      });
      const input = dialog.getByRole("textbox", {
        name: "Target project ID",
        exact: true,
      });
      const url = page.url();

      for (const action of ["Escape", "Cancel", "Close"]) {
        await trigger.press("Enter");
        await expect(picker.or(input)).toBeFocused();
        if (await picker.isVisible()) {
          await expect(picker).toHaveText("Select a project");
          await picker.press("Enter");
          await page
            .getByRole("option", { name: "Enter project ID", exact: true })
            .click();
        }
        await expect(input).toHaveValue("");
        await input.fill("discarded-project-id");
        await expect(
          dialog.getByRole("button", { name: grant, exact: true }),
        ).toBeDisabled();
        await dismiss(page, dialog, action);
        await expect(trigger).toBeFocused();
        await expect(page).toHaveURL(url);
      }
    });

    test("dismissing the revoke confirmation returns focus to the existing grant", async ({
      page,
    }) => {
      const sharing = page.getByRole("region", { name: region, exact: true });
      test.skip(!(await sharing.isVisible()), "Requires sharing support");
      await expect(
        sharing.getByText(`Loading ${region.toLowerCase()}.`, { exact: true }),
      ).toBeHidden();
      const trigger = sharing
        .getByRole("button", {
          name: menu
            ? /^Address group sharing actions for /
            : new RegExp(`^${revoke} for `),
        })
        .first();
      test.skip(
        !(await trigger.isVisible()),
        "Requires a revocable project grant",
      );
      const dialog = page.getByRole("dialog", { name: revoke, exact: true });
      const url = page.url();

      for (const action of ["Escape", "Cancel", "Close"]) {
        await trigger.press("Enter");
        if (menu)
          await page
            .getByRole("menuitem", { name: revoke, exact: true })
            .press("Enter");
        await expect(
          dialog.getByRole("button", { name: "Cancel", exact: true }),
        ).toBeFocused();
        await dismiss(page, dialog, action);
        await expect(trigger).toBeFocused();
        await expect(page).toHaveURL(url);
      }
    });
  });
}
