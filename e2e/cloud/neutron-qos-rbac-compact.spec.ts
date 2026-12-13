import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

test.beforeEach(async ({ page }) => {
  const project = process.env.SUNRISE_E2E_CLOUD_NETWORK_PROJECT;
  if (!project) return;
  const trigger = page.getByRole("button", { name: /^Project: / });
  if ((await trigger.getAttribute("aria-label")) === `Project: ${project}`)
    return;
  await trigger.click();
  await page.getByRole("menuitemradio", { name: project, exact: true }).click();
  await expect(trigger).toHaveAttribute("aria-label", `Project: ${project}`);
});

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

async function checkEmptyFilter(page: Page, table: Locator, field: string) {
  await page.setViewportSize({ width: 320, height: 900 });
  await expectCompactFit(table);
  await page.getByRole("combobox", { name: "Filter", exact: true }).click();
  await page.getByRole("option", { name: field, exact: true }).click();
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
}

const rowDetails = async (table: Locator, toggle: Locator) => {
  await toggle.press("Enter");
  return table.locator(`[id="${await toggle.getAttribute("aria-controls")}"]`);
};

test.describe("QoS Policies", () => {
  test.use({ cloudReturnTo: "/networking/qos-policies" });

  test("keeps the filtered empty state in view", async ({ page }) => {
    await checkEmptyFilter(
      page,
      page.getByRole("table", { name: "QoS policies", exact: true }),
      "Name",
    );
  });

  test("keeps access, owner and policy links visible", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 900 });
    const table = page.getByRole("table", {
      name: "QoS policies",
      exact: true,
    });
    const toggle = table.getByRole("button", { name: /^Details for / }).first();
    const empty = table.getByText("No QoS policies found.", { exact: true });
    await expect(toggle.or(empty)).toBeVisible();
    test.skip(await empty.isVisible(), "Requires a project with a QoS policy");
    const row = table
      .getByRole("row")
      .filter({ has: page.getByRole("button", { name: /^Details for / }) })
      .first();
    const access = row.getByText(/^(Owned|Shared)$/);
    await expect(access).toBeVisible();
    const shared = (await access.textContent()) === "Shared";
    const link = row.getByRole("link");
    const href = (await link.getAttribute("href"))!;
    const name = (await link.textContent())!;
    expect(href).toMatch(/^\/networking\/qos-policies\/[^/]+$/);
    const details = await rowDetails(table, toggle);
    await expect(
      details.getByRole("link", { name, exact: true }),
    ).toHaveAttribute("href", href);
    await expect(
      details.getByRole("button", { name: "Copy ID", exact: true }),
    ).toBeVisible();
    await expect(
      details.getByText("Owner", { exact: true }).locator("..").locator("dd"),
    ).not.toBeEmpty();
    await expectCompactFit(table);
    await link.click();
    await expect(page).toHaveURL(new RegExp(`${href}$`));
    await expect(
      page.getByRole("heading", { name: "Policy details", exact: true }),
    ).toBeVisible();
    if (shared) {
      await expect(page.getByText("Read-only", { exact: true })).toBeVisible();
      await expect(
        page.getByRole("button", { name: /^(Edit|Delete)$/ }),
      ).toHaveCount(0);
    }
  });
});

test.describe("RBAC Policies", () => {
  test.use({ cloudReturnTo: "/networking/rbac-policies" });

  test("keeps the filtered empty state in view", async ({ page }) => {
    await checkEmptyFilter(
      page,
      page.getByRole("table", { name: "RBAC policies", exact: true }),
      "Resource",
    );
  });

  test("keeps grant targets, action restrictions and policy IDs accessible", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 540 });
    const table = page.getByRole("table", {
      name: "RBAC policies",
      exact: true,
    });
    const toggle = table.getByRole("button", { name: /^Details for / }).first();
    const empty = table.getByText("No RBAC policies found.", { exact: true });
    await expect(toggle.or(empty)).toBeVisible();
    test.skip(
      await empty.isVisible(),
      "Requires a project with visible RBAC policies",
    );
    const targetHeader = table.getByRole("columnheader", {
      name: "Target project",
      exact: true,
    });
    const headerButton = targetHeader.getByRole("button");
    await headerButton.press("Enter");
    await expect(targetHeader).toHaveAttribute("aria-sort", "ascending");
    const row = table
      .getByRole("row")
      .filter({ has: page.getByRole("button", { name: /^Details for / }) })
      .first();
    const target = row.getByRole("cell").nth(1);
    await expect(target).toHaveText(/\S/);
    const details = await rowDetails(table, toggle);
    const direction = details
      .getByText("Direction", { exact: true })
      .locator("..")
      .locator("dd");
    await expect(direction).toHaveText(
      /^(All-project grant|Incoming|Outgoing)$/,
    );
    await expect(
      details.getByRole("button", { name: "Copy ID", exact: true }),
    ).toBeVisible();
    await expect(
      details.getByRole("button", { name: "Copy resource ID", exact: true }),
    ).toBeVisible();
    const actions = details.getByRole("button", { name: / actions for / });
    const targetName = (await target.textContent())?.trim();
    if (
      (await direction.textContent()) !== "Outgoing" ||
      targetName === "All projects"
    ) {
      await expect(actions).toHaveCount(0);
      await expect(
        details.getByText("Read-only", { exact: true }),
      ).toBeVisible();
    } else if (await actions.isVisible()) {
      await actions.press("Enter");
      await page.getByRole("menuitem", { name: /^Revoke / }).click();
      const dialog = page.getByRole("dialog", { name: /^Revoke / });
      await expect(
        dialog.getByText(targetName!, { exact: true }),
      ).toBeVisible();
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect(actions).toBeFocused();
    }
    for (const width of [320, 390, 720]) {
      await page.setViewportSize({ width, height: 900 });
      await expectCompactFit(table);
      await expect
        .poll(() =>
          headerButton.evaluate(
            (element) => element.scrollWidth - element.clientWidth,
          ),
        )
        .toBe(0);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(targetHeader).toHaveAttribute("aria-sort", "ascending");
    await expect(
      table.getByRole("columnheader", { name: "Direction", exact: true }),
    ).toBeVisible();
  });
});
