import { expect, test } from "./fixtures";

const resources = [
  {
    path: "/key-manager/containers",
    tableName: "secret containers",
    deleteAction: "Delete container",
    deleteTitle: "Delete secret container?",
    expandedField: "Secrets",
    detailSection: "Secret references",
  },
  {
    path: "/key-manager/orders",
    tableName: "key orders",
    deleteAction: "Delete order",
    deleteTitle: "Delete key order?",
    expandedField: "Result",
    detailSection: "Requested key metadata",
  },
] as const;

for (const resource of resources) {
  test.describe(resource.tableName, () => {
    test.use({ cloudReturnTo: resource.path });

    test("fits compact view and preserves links and deletion cancellation", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height: 900 });
      const table = page.getByRole("table", {
        name: resource.tableName,
        exact: true,
      });
      await expect(table).toHaveAttribute("data-layout", "compact");
      await expect
        .poll(() =>
          table.evaluate((element) => {
            const scroller = element.parentElement!;
            const root = document.documentElement;
            return Math.max(
              scroller.scrollWidth - scroller.clientWidth,
              root.scrollWidth - root.clientWidth,
            );
          }),
        )
        .toBe(0);

      const rowToggle = page.getByRole("button", { name: /^Details for / });
      const toggle = table
        .getByRole("button", { name: /^Details for / })
        .first();
      const empty = table.getByText(`No ${resource.tableName} found.`, {
        exact: true,
      });
      await expect(toggle.or(empty)).toBeVisible();
      test.skip(
        await empty.isVisible(),
        `Requires a project with ${resource.tableName}`,
      );

      const row = table.getByRole("row").filter({ has: rowToggle }).first();
      await expect(row.getByRole("cell").nth(1)).not.toBeEmpty();
      const link = row.getByRole("link");
      const href = (await link.getAttribute("href"))!;
      await toggle.press("Enter");
      const expanded = table.locator(
        `[id="${await toggle.getAttribute("aria-controls")}"]`,
      );
      await expect(
        expanded.getByText(resource.expandedField, { exact: true }),
      ).toBeVisible();
      await expect(
        expanded
          .getByText("Name", { exact: true })
          .locator("..")
          .getByRole("link"),
      ).toHaveAttribute("href", href);
      const remove = expanded.getByRole("button", {
        name: resource.deleteAction,
        exact: true,
      });
      await remove.click();
      const dialog = page.getByRole("dialog", {
        name: resource.deleteTitle,
        exact: true,
      });
      await expect(
        dialog.getByRole("button", {
          name: resource.deleteAction,
          exact: true,
        }),
      ).toBeDisabled();
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(remove).toBeFocused();
      await link.click();
      await expect(page).toHaveURL(new RegExp(`${href}$`));
      await expect(
        page.getByRole("heading", {
          name: resource.detailSection,
          exact: true,
        }),
      ).toBeVisible();
    });
  });
}
