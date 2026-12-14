import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

test.use({ cloudReturnTo: "/networking/load-balancers" });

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

const loadBalancerTable = (page: Page) =>
  page.getByRole("table", { name: "load balancers", exact: true });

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

test("compact Load Balancers preserves VIP, provisioning status, and row actions", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const table = loadBalancerTable(page);
  const toggle = table.getByRole("button", { name: /^Details for / }).first();
  const empty = table.getByText("No load balancers found.", { exact: true });
  await expect(toggle.or(empty)).toBeVisible();
  test.skip(await empty.isVisible(), "Requires a project with a load balancer");

  const status = table.getByRole("columnheader", {
    name: "Operating",
    exact: true,
  });
  await status.getByRole("button").press("Enter");
  await expect(status).toHaveAttribute("aria-sort", "ascending");
  const row = table
    .getByRole("row")
    .filter({
      has: page.getByRole("button", { name: /^Details for / }),
    })
    .first();
  const link = row.getByRole("link");
  const href = (await link.getAttribute("href"))!;
  const label = (await link.textContent())!;
  expect(href).toMatch(/^\/networking\/load-balancers\/[^/]+$/);
  await expect(row.getByRole("cell").nth(2)).not.toBeEmpty();
  await toggle.press("Enter");
  const details = table.locator(
    `[id="${await toggle.getAttribute("aria-controls")}"]`,
  );
  const field = (name: string) =>
    details.getByText(name, { exact: true }).locator("..").locator("dd");
  await expect(field("Name").getByRole("link")).toHaveAttribute("href", href);
  await expect(field("VIP Address")).not.toBeEmpty();
  await expect(field("Provisioning Status")).not.toBeEmpty();
  const edit = field("Actions").getByRole("button", { name: /^Edit / });
  const remove = field("Actions").getByRole("button", { name: /^Delete / });
  await expect(edit).toBeVisible();
  await expect(remove).toBeVisible();
  if (await field("Provisioning Status").getByRole("status").count()) {
    await expect(edit).toBeDisabled();
    await expect(remove).toBeDisabled();
  } else {
    await edit.click();
    const dialog = page.getByRole("dialog", {
      name: "Edit load balancer",
      exact: true,
    });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(edit).toBeFocused();
    await remove.click();
    const confirmation = page.getByRole("dialog", {
      name: "Delete load balancer?",
      exact: true,
    });
    await expect(
      confirmation.getByRole("button", {
        name: "Delete load balancer",
        exact: true,
      }),
    ).toBeDisabled();
    await expect
      .poll(() =>
        confirmation.evaluate(
          (element) => element.scrollWidth - element.clientWidth,
        ),
      )
      .toBe(0);
    await confirmation
      .getByRole("button", { name: "Cancel", exact: true })
      .click();
    await expect(confirmation).toBeHidden();
    await expect(remove).toBeFocused();
  }
  for (const width of [320, 390, 720]) {
    await page.setViewportSize({ width, height: 900 });
    await expectCompactFit(table);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(
    table.getByRole("columnheader", { name: "Operating Status", exact: true }),
  ).toHaveAttribute("aria-sort", "ascending");
  await expect(
    table.getByRole("columnheader", { name: "VIP Address", exact: true }),
  ).toBeVisible();
  await page.setViewportSize({ width: 320, height: 900 });
  await toggle.press("Space");
  await expect(toggle).toBeFocused();
  await expect(details).toBeHidden();
  await link.click();
  await expect(page).toHaveURL(new RegExp(`${href}$`));
  await expect(
    page.getByRole("heading", { name: "Current status", exact: true }),
  ).toBeVisible();
  await expect
    .poll(() =>
      page
        .getByRole("heading", { name: label, exact: true })
        .evaluate((element) => element.scrollWidth - element.clientWidth),
    )
    .toBe(0);
});

test("the direct load balancer create link returns focus and discards the draft", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/networking/load-balancers?create=load-balancer");
  const list = page.getByRole("region", {
    name: "Load balancers list",
    exact: true,
  });
  const create = list.getByRole("button", {
    name: "Create load balancer",
    exact: true,
  });
  const dialog = page.getByRole("dialog", {
    name: "Create load balancer",
    exact: true,
  });
  const name = dialog.getByRole("textbox", { name: "Name", exact: true });
  await expect(dialog).toBeVisible();
  await name.fill("Unsaved load balancer");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page).not.toHaveURL(/create=load-balancer/);
  await expect(create).toBeFocused();
  await create.press("Enter");
  await expect(name).toHaveValue("");
  await dialog
    .getByRole("button", { name: "Cancel", exact: true })
    .press("Enter");
  await expect(dialog).toBeHidden();
  await expect(create).toBeFocused();
});

test("canceling a load balancer detail dialog restores the originating control", async ({
  page,
}) => {
  const table = loadBalancerTable(page);
  await expect(table).toBeVisible();
  const link = table.locator('a[href^="/networking/load-balancers/"]').first();
  test.skip(
    !(await link.isVisible()),
    "Requires a project with a load balancer",
  );
  await link.click();
  for (const [command, title] of [
    ["Edit", "Edit load balancer"],
    ["Delete", "Delete load balancer?"],
  ] as const) {
    const control = page.getByRole("button", { name: command, exact: true });
    await expect(control).toBeVisible();
    test.skip(
      await control.isDisabled(),
      `${command} is unavailable during provisioning`,
    );
    await control.press("Enter");
    const dialog = page.getByRole("dialog", { name: title, exact: true });
    await expect(dialog).toBeVisible();
    await dialog
      .getByRole("button", { name: "Close", exact: true })
      .press("Enter");
    await expect(dialog).toBeHidden();
    await expect(control).toBeFocused();
  }
});

test("compact Load Balancers keeps empty and filtered states in view", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const table = loadBalancerTable(page);
  await expectCompactFit(table);
  await page.getByRole("combobox", { name: "Filter", exact: true }).click();
  await page.getByRole("option", { name: "Name", exact: true }).click();
  await page.getByRole("option", { name: "Equals", exact: true }).click();
  const value = randomUUID();
  await page.getByPlaceholder("Type value...").fill(value);
  await page
    .getByRole("option", { name: `Use "${value}"`, exact: true })
    .click();
  await expect(
    table.getByText("No loaded rows match the filters.", { exact: true }),
  ).toBeVisible();
  await expectCompactFit(table);
  await page
    .getByRole("button", { name: "Clear filters", exact: true })
    .click();
  const tags = page.getByRole("button", { name: "Tag filter", exact: true });
  if (await tags.isVisible()) {
    await tags.click();
    await page
      .getByRole("textbox", { name: "Tag", exact: true })
      .fill(`qa:${randomUUID()}`);
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Tag filter, 1 active", exact: true }),
    ).toBeVisible();
    await expect(
      table.getByText("No load balancers found.", { exact: true }),
    ).toBeVisible();
    await expectCompactFit(table);
  }
});
