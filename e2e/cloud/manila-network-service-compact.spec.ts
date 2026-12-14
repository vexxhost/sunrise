import { randomUUID } from "node:crypto";
import type { Locator } from "@playwright/test";
import { expect, test } from "./fixtures";

const tables = [
  {
    name: "share networks",
    resource: "share network",
    intent: "share-network",
    path: "share-networks",
    secondary: "Subnets",
    detailField: "Description",
    detailValue: /\S/,
  },
  {
    name: "security services",
    resource: "security service",
    intent: "security-service",
    path: "security-services",
    secondary: "Status",
    detailField: "Type",
    detailValue: /^(Active Directory|Kerberos|LDAP)$/,
  },
] as const;

async function expectCompactFit(table: Locator) {
  await expect(table).toHaveAttribute("data-layout", "compact");
  await expect
    .poll(() =>
      table.evaluate((element) => {
        const scroller = element.parentElement!;
        return Math.max(
          scroller.scrollWidth - scroller.clientWidth,
          document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        );
      }),
    )
    .toBe(0);
}

for (const config of tables) {
  const path = `/shared-file-systems/${config.path}`;

  test.describe(config.name, () => {
    test.use({ cloudReturnTo: path });

    test.beforeEach(async ({ page }) => {
      const project = process.env.SUNRISE_E2E_CLOUD_SHARE_PROJECT;
      if (!project) return;
      const trigger = page.getByRole("button", { name: /^Project: / });
      if ((await trigger.getAttribute("aria-label")) === `Project: ${project}`)
        return;
      await trigger.click();
      await page
        .getByRole("menuitemradio", { name: project, exact: true })
        .click();
      await expect(trigger).toHaveAttribute(
        "aria-label",
        `Project: ${project}`,
      );
    });

    test("keeps the filtered empty state in view on a phone", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height: 900 });
      const table = page.getByRole("table", { name: config.name, exact: true });
      await expectCompactFit(table);
      await page.getByRole("combobox", { name: "Filter", exact: true }).click();
      await page.getByRole("option", { name: "Name", exact: true }).click();
      await page.getByRole("option", { name: "Equals", exact: true }).click();
      await page.getByPlaceholder("Type value...").fill(randomUUID());
      await page.getByRole("option", { name: /^Use "/ }).click();
      const empty = table.getByText("No loaded rows match the filters.", {
        exact: true,
      });
      await expect(empty).toBeVisible();
      await expectCompactFit(table);
      await page
        .getByRole("button", { name: "Clear filters", exact: true })
        .click();
      await expect(empty).toBeHidden();
    });

    test("returns focus and discards a create draft", async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const label = `Create ${config.resource}`;
      const trigger = page.getByRole("button", { name: label, exact: true });
      const dialog = page.getByRole("dialog", { name: label, exact: true });
      const name = dialog.getByRole("textbox", { name: "Name", exact: true });

      for (const action of ["Escape", "Cancel", "Close"]) {
        await trigger.press("Enter");
        await expect(name).toHaveValue("");
        await name.fill("unsaved-manila-network-draft");
        if (action === "Escape") await page.keyboard.press("Escape");
        else
          await dialog
            .getByRole("button", { name: action, exact: true })
            .press("Enter");
        await expect(dialog).toBeHidden();
        await expect(trigger).toBeFocused();
      }

      await page.goto(`${path}?create=${config.intent}`);
      await expect(name).toHaveValue("");
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(page).toHaveURL(
        (url) => url.pathname === path && !url.searchParams.has("create"),
      );
      const list =
        config.resource === "share network"
          ? "Share networks list"
          : "Security services list";
      await expect(
        page.getByRole("region", { name: list, exact: true }),
      ).toBeFocused();
    });

    if (config.intent === "share-network") {
      test("hands focus from the network editor to the attach dialog", async ({
        page,
      }) => {
        const table = page.getByRole("table", {
          name: config.name,
          exact: true,
        });
        await expect(table).toBeVisible();
        const network = table.locator(`tbody a[href^="${path}/"]`).first();
        test.skip(!(await network.isVisible()), "Requires a share network");
        await network.click();

        const edit = page.getByRole("button", {
          name: "Edit share network",
          exact: true,
        });
        await edit.press("Enter");
        const editor = page.getByRole("dialog", {
          name: "Edit share network",
          exact: true,
        });
        await editor
          .getByRole("tab", { name: "Security services", exact: true })
          .click();
        const attach = editor.getByRole("button", {
          name: "Attach service",
          exact: true,
        });
        const unavailable = editor.getByText(
          /before changing security services|already in progress|does not support security-service updates/,
        );
        await expect(attach).toBeVisible();
        test.skip(
          await unavailable.isVisible(),
          "Requires a network that permits service changes",
        );
        await expect(attach).toBeEnabled();
        await attach.press("Enter");

        const dialog = page.getByRole("dialog", {
          name: "Attach security service",
          exact: true,
        });
        await expect(editor).toBeHidden();
        await expect(dialog).toBeVisible();
        await expect
          .poll(() =>
            dialog.evaluate((element) =>
              element.contains(document.activeElement),
            ),
          )
          .toBe(true);
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
        await expect(
          page.getByRole("heading", { name: "Security Services", exact: true }),
        ).toBeFocused();
      });
    }

    test("preserves details, selection and single-row actions", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height: 900 });
      const table = page.getByRole("table", { name: config.name, exact: true });
      const rows = table.getByRole("row").filter({
        has: page.getByRole("checkbox", { name: "Select row", exact: true }),
      });
      const empty = table.getByText(`No ${config.name} found.`, {
        exact: true,
      });
      await expect(rows.first().or(empty)).toBeVisible();
      test.skip(
        await empty.isVisible(),
        `Requires at least one Manila ${config.resource}`,
      );

      const nameHeader = table.getByRole("columnheader", {
        name: "Name",
        exact: true,
      });
      await nameHeader.getByRole("button").press("Enter");
      await expect(nameHeader).toHaveAttribute("aria-sort", "ascending");
      await expect(
        table.getByRole("columnheader", {
          name: config.secondary,
          exact: true,
        }),
      ).toBeVisible();
      const row = rows.first();
      const link = row.getByRole("link");
      const href = (await link.getAttribute("href"))!;
      const name = (await link.textContent())!;
      expect(href).toMatch(new RegExp(`^${path}/[^/]+$`));
      const secondaryCell = row.getByRole("cell").nth(2);
      await expect(secondaryCell).toHaveText(
        config.secondary === "Subnets" ? /^\d+$/ : /\S/,
      );

      const toggle = row.getByRole("button", {
        name: `Details for ${name}`,
        exact: true,
      });
      await toggle.press("Enter");
      const details = table.locator(
        `[id="${await toggle.getAttribute("aria-controls")}"]`,
      );
      await expect(
        details.getByRole("link", { name, exact: true }),
      ).toHaveAttribute("href", href);
      await expect(
        details.getByRole("button", { name: "Copy ID", exact: true }),
      ).toBeVisible();
      const field = details
        .getByText(config.detailField, { exact: true })
        .locator("..")
        .locator("dd");
      await expect(field).toHaveText(config.detailValue);
      for (const width of [320, 390, 720]) {
        await page.setViewportSize({ width, height: 900 });
        await expectCompactFit(table);
      }

      await page.setViewportSize({ width: 320, height: 540 });
      await toggle.press("Space");
      await expect(toggle).toBeFocused();
      await expect(details).toBeHidden();
      const actions = page.getByRole("button", {
        name: "Actions",
        exact: true,
      });
      const edit = page.getByRole("menuitem", { name: "Edit", exact: true });
      const remove = page.getByRole("menuitem", {
        name: "Delete",
        exact: true,
      });
      const selected = row.getByRole("checkbox", {
        name: "Select row",
        exact: true,
      });
      await expect(actions).toBeDisabled();
      await selected.press("Space");
      if ((await rows.count()) > 1) {
        const another = rows
          .nth(1)
          .getByRole("checkbox", { name: "Select row", exact: true });
        await another.press("Space");
        await actions.press("Enter");
        await expect(edit).toBeDisabled();
        await expect(remove).toBeDisabled();
        await page.keyboard.press("Escape");
        await another.press("Space");
      }
      await actions.press("Enter");
      await expect(edit).toBeEnabled();
      await remove.click();
      const dialog = page.getByRole("dialog", {
        name: new RegExp(`^Delete ${config.resource}`),
      });
      await expect(
        dialog.getByRole("button", {
          name: `Delete ${config.resource}`,
          exact: true,
        }),
      ).toBeDisabled();
      await expect
        .poll(() =>
          dialog.evaluate(
            (element) => element.scrollWidth - element.clientWidth,
          ),
        )
        .toBe(0);
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect(actions).toBeFocused();

      await actions.press("Enter");
      await edit.press("Enter");
      const editor = page.getByRole("dialog", {
        name: `Edit ${config.resource}`,
        exact: true,
      });
      const draft = editor.getByRole("textbox", { name: "Name", exact: true });
      await draft.fill("unsaved-rename");
      await page.keyboard.press("Escape");
      await expect(editor).toBeHidden();
      await expect(actions).toBeFocused();

      await page.setViewportSize({ width: 1440, height: 900 });
      await expect(nameHeader).toHaveAttribute("aria-sort", "ascending");
      await expect(
        table.getByRole("columnheader", {
          name: config.detailField,
          exact: true,
        }),
      ).toBeVisible();
      await expect(selected).toBeChecked();
    });
  });
}
