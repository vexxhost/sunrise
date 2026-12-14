import type { Locator } from "@playwright/test";
import { expect, test } from "./fixtures";

test.use({ cloudReturnTo: "/identity/application-credentials" });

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

test("compact credentials preserve expiry, restrictions, and deletion cancellation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const table = page.getByRole("table", {
    name: "application credentials",
    exact: true,
  });
  await expectCompactFit(table);
  const empty = table.getByText("No application credentials found.", {
    exact: true,
  });
  const toggle = table.getByRole("button", { name: /^Details for / }).first();
  await expect(toggle.or(empty)).toBeVisible();
  test.skip(
    await empty.isVisible(),
    "Requires a project with an application credential",
  );

  const row = table
    .getByRole("row")
    .filter({
      has: page.getByRole("button", { name: /^Details for / }),
    })
    .first();
  await expect(row.getByRole("cell").nth(1)).toHaveText(/UTC|Never|Unknown/);
  const link = row.getByRole("link");
  const href = (await link.getAttribute("href"))!;
  await toggle.press("Enter");
  const details = table.locator(
    `[id="${await toggle.getAttribute("aria-controls")}"]`,
  );
  const field = (name: string) =>
    details
      .locator("dt")
      .filter({ hasText: new RegExp(`^${name}$`) })
      .locator("..")
      .locator("dd");
  await expect(field("Access Rules")).toHaveText(/^\d+$/);
  await expect(field("Roles")).not.toBeEmpty();
  await expect(field("Name").getByRole("link")).toHaveAttribute("href", href);
  const remove = field("Actions").getByRole("button", { name: /^Delete / });
  await remove.click();
  const dialog = page.getByRole("dialog", {
    name: "Delete application credential?",
    exact: true,
  });
  await expect(
    dialog.getByRole("button", { name: "Delete credential", exact: true }),
  ).toBeDisabled();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(remove).toBeFocused();
  await toggle.press("Space");
  await expect(details).toBeHidden();
  await link.click();
  await expect(page).toHaveURL(new RegExp(`${href}$`));
  const rules = page.getByRole("table", { name: "access rules", exact: true });
  const noRules = page.getByText(
    "No API access rules restrict this credential.",
    { exact: true },
  );
  await expect(rules.or(noRules)).toBeVisible();
  if (await rules.isVisible()) {
    const rule = rules
      .getByRole("button", { name: /^Details for access rule / })
      .first();
    await rule.press("Enter");
    const ruleDetails = rules.locator(
      `[id="${await rule.getAttribute("aria-controls")}"]`,
    );
    await expect(ruleDetails.getByText("Path", { exact: true })).toBeVisible();
    await expectCompactFit(rules);
  }
});
