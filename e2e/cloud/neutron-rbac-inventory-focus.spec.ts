import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const path = "/networking/rbac-policies";
const createLabel = /^Create (RBAC|network) grant$/;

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
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("Create grant restores focus and resets the resource draft on dismissal", async ({
  page,
}) => {
  const trigger = page.getByRole("button", { name: createLabel });
  await expect(
    page.getByRole("heading", { name: "RBAC Policies", exact: true }),
  ).toBeVisible();
  test.skip(
    !(await trigger.isVisible()),
    "Requires permission to create grants",
  );
  const dialog = page.getByRole("dialog", { name: createLabel });
  const type = dialog.getByRole("combobox", {
    name: "Resource type",
    exact: true,
  });
  const network = dialog.getByRole("combobox", {
    name: "Network",
    exact: true,
  });
  const url = page.url();

  for (const action of ["Escape", "Cancel", "Close"]) {
    await trigger.press("Enter");
    await expect(network).toBeVisible();
    if (await type.isVisible()) {
      await expect(type).toHaveText("Network");
      await type.press("Enter");
      await page
        .getByRole("option")
        .filter({ hasNotText: /^Network$/ })
        .first()
        .click();
      await expect(type).not.toHaveText("Network");
    }
    await expect(
      dialog.getByRole("button", { name: "Create grant", exact: true }),
    ).toBeDisabled();
    await dismiss(page, dialog, action);
    await expect(trigger).toBeFocused();
    await expect(page).toHaveURL(url);
  }
});

test("row dialogs preserve focus, filters, sorting, and compact details when cancelled", async ({
  page,
}) => {
  const table = page.getByRole("table", { name: "RBAC policies", exact: true });
  const unavailable = page.getByText(
    /policies are unavailable|do not have permission to list Neutron RBAC policies/,
  );
  await expect(table.or(unavailable)).toBeVisible();
  test.skip(
    await unavailable.isVisible(),
    "Requires access to the RBAC inventory",
  );
  const header = table.getByRole("columnheader", {
    name: "Target project",
    exact: true,
  });
  await header.getByRole("button").press("Enter");
  await expect(header).toHaveAttribute("aria-sort", "ascending");
  await page.getByRole("combobox", { name: "Filter", exact: true }).click();
  await page.getByRole("option", { name: "Direction", exact: true }).click();
  await page.getByRole("option", { name: "Equals", exact: true }).click();
  await page.getByPlaceholder("Type value...").fill("Outgoing");
  await page
    .getByRole("option", { name: /^(Outgoing|Use "Outgoing")$/ })
    .click();
  const filter = page.getByRole("button", {
    name: 'Remove filter: Direction Equals "Outgoing"',
    exact: true,
  });

  let actionTrigger: Locator | undefined;
  let disclosure: Locator | undefined;
  for (const toggle of await table
    .getByRole("button", { name: /^Details for / })
    .all()) {
    await toggle.press("Enter");
    const details = table.locator(
      `[id="${await toggle.getAttribute("aria-controls")}"]`,
    );
    const trigger = details.getByRole("button", { name: / actions for / });
    if (await trigger.isVisible()) {
      actionTrigger = trigger;
      disclosure = toggle;
      break;
    }
    await toggle.press("Enter");
  }
  test.skip(!actionTrigger, "Requires a manageable outgoing grant");
  if (!actionTrigger || !disclosure) return;
  const url = page.url();

  for (const name of ["Change target project", /^Revoke /]) {
    for (const action of ["Escape", "Cancel", "Close"]) {
      await actionTrigger.press("Enter");
      await page.getByRole("menuitem", { name, exact: true }).press("Enter");
      const dialog = page.getByRole("dialog", { name, exact: true });
      await expect(dialog).toBeVisible();
      await dismiss(page, dialog, action);
      await expect(actionTrigger).toBeFocused();
      await expect(disclosure).toHaveAttribute("aria-expanded", "true");
      await expect(header).toHaveAttribute("aria-sort", "ascending");
      await expect(filter).toBeVisible();
      await expect(page).toHaveURL(url);
    }
  }
});
