import { randomUUID } from "node:crypto";
import { expect, test } from "./fixtures";

test.use({ cloudReturnTo: "/compute/instances" });

test.beforeEach(async ({ page }) => {
  const project = process.env.SUNRISE_E2E_CLOUD_INSTANCE_PROJECT;
  if (project) {
    const trigger = page.getByRole("button", { name: /^Project: / });
    if ((await trigger.getAttribute("aria-label")) !== `Project: ${project}`) {
      await trigger.click();
      await page
        .getByRole("menuitemradio", { name: project, exact: true })
        .click();
      await expect(trigger).toHaveAttribute(
        "aria-label",
        `Project: ${project}`,
      );
    }
  }
  const table = page.getByRole("table", { name: "instances", exact: true });
  const empty = table.getByText("No instances found.", { exact: true });
  await expect(table.getByRole("link").first().or(empty)).toBeVisible();
  test.skip(
    await empty.isVisible(),
    "A project with at least one instance is required",
  );
});

test("the compact instance table keeps status, details and selection in reach", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 780 });
  const table = page.getByRole("table", { name: "instances", exact: true });
  const row = table
    .getByRole("row")
    .filter({
      has: page.getByRole("checkbox", { name: "Select row" }),
    })
    .first();
  await expect(
    table.getByRole("columnheader", { name: "Name", exact: true }),
  ).toBeVisible();
  await expect(
    table.getByRole("columnheader", { name: "Status", exact: true }),
  ).toBeVisible();
  await expect(
    table.getByRole("columnheader", { name: "ID", exact: true }),
  ).toHaveCount(0);
  const nameHeader = table.getByRole("columnheader", {
    name: "Name",
    exact: true,
  });
  await nameHeader.getByRole("button").press("Enter");
  await expect(nameHeader).toHaveAttribute("aria-sort", "ascending");
  const name = row.getByRole("link").first();
  const details = row.getByRole("button", { name: /^Details for / });
  await expect(name).toHaveAttribute("href", /^\/compute\/instances\/[^/]+/);
  await details.press("Enter");
  await expect(details).toHaveAttribute("aria-expanded", "true");
  await expect(
    table.getByRole("button", { name: "Copy ID", exact: true }),
  ).toBeVisible();

  for (const width of [320, 390, 720]) {
    await page.setViewportSize({ width, height: 780 });
    await expect
      .poll(() =>
        table.evaluate((element) => {
          const container = element.parentElement!;
          return Math.max(
            container.scrollWidth - container.clientWidth,
            document.documentElement.scrollWidth -
              document.documentElement.clientWidth,
          );
        }),
      )
      .toBe(0);
  }

  await details.press("Space");
  await expect(details).toBeFocused();
  await expect(details).toHaveAttribute("aria-expanded", "false");
  const selected = row.getByRole("checkbox", { name: "Select row" });
  await selected.press("Space");
  await expect(selected).toBeChecked();
  const actions = page.getByRole("button", { name: "Actions", exact: true });
  await actions.press("Enter");
  await expect(
    page.getByRole("menuitem", { name: "Delete", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(
    table.getByRole("columnheader", { name: "ID", exact: true }),
  ).toBeVisible();
  await expect(
    table.getByRole("columnheader", { name: "Instance Name", exact: true }),
  ).toHaveAttribute("aria-sort", "ascending");
  await expect(
    table.getByRole("button", { name: /^Details for / }),
  ).toHaveCount(0);
  await expect(selected).toBeChecked();
  await expect(actions).toBeEnabled();
});

test("the compact instance filters and empty state fit a narrow screen", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 780 });
  const filter = page.getByRole("combobox", { name: "Filter", exact: true });
  await filter.click();
  const field = page.getByPlaceholder("Search fields...");
  await expect(field).toBeVisible();
  const fieldBounds = await field.boundingBox();
  expect(fieldBounds!.x).toBeGreaterThanOrEqual(0);
  expect(fieldBounds!.x + fieldBounds!.width).toBeLessThanOrEqual(320);
  await page
    .getByRole("option", { name: "Instance Name", exact: true })
    .click();
  await page.getByRole("option", { name: "Equals", exact: true }).click();
  await page.getByPlaceholder("Type value...").fill(randomUUID());
  await page.getByRole("option", { name: /^Use "/ }).click();
  await expect(
    page
      .getByRole("table", { name: "instances", exact: true })
      .getByText("No loaded rows match the filters.", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(filter).toBeFocused();
  await expect(
    page.getByRole("button", { name: /^Details for / }).first(),
  ).toBeVisible();
});

test("an instance field suggestion applies its full value and survives reload and history", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const table = page.getByRole("table", { name: "instances", exact: true });
  const nameLink = table.getByRole("link").first();
  const name = (await nameLink.innerText()).trim();
  const trigger = page.getByRole("combobox", { name: "Filter", exact: true });
  const chips = page.getByRole("group", { name: "Filters on loaded rows" });
  await trigger.click();
  await page
    .getByRole("option", { name: "Instance Name", exact: true })
    .click();
  await page.getByRole("option", { name: "Equals", exact: true }).click();
  await page.getByPlaceholder("Type value...").fill(name.slice(0, 1));
  await page.getByRole("option", { name, exact: true }).click();
  const chip = chips.getByRole("button", {
    name: `Remove filter: Instance Name Equals "${name}"`,
    exact: true,
  });
  await expect(chip).toBeVisible();
  await expect(trigger).toBeFocused();
  expect(new URL(page.url()).searchParams.get("fieldFilter")).toBe(
    JSON.stringify(["name", "equals", name]),
  );
  await expect(
    table.getByRole("link", { name, exact: true }).first(),
  ).toBeVisible();
  await page.reload();
  await expect(chip).toBeVisible();
  await expect(
    table.getByRole("link", { name, exact: true }).first(),
  ).toBeVisible();
  await chip.press("Enter");
  await expect(chip).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await page.goBack();
  await expect(chip).toBeVisible();
  await page.goForward();
  await expect(chip).toHaveCount(0);
});

test("compact instance rows honor optional columns without hiding the summary", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const table = page.getByRole("table", { name: "instances", exact: true });
  await page.getByRole("button", { name: "Table settings" }).click();
  const settings = page.getByRole("dialog", { name: "Table Settings" });
  for (const label of ["Instance Name", "Status", "IP Address"]) {
    const column = settings.getByRole("checkbox", { name: label, exact: true });
    await expect(column).toBeChecked();
    await column.click();
    await expect(column).not.toBeChecked();
  }
  await settings.getByRole("button", { name: "Close", exact: true }).click();
  await expect(
    table.getByRole("columnheader", { name: "Name", exact: true }),
  ).toBeVisible();
  await expect(
    table.getByRole("columnheader", { name: "Status", exact: true }),
  ).toBeVisible();
  await table
    .getByRole("button", { name: /^Details for / })
    .first()
    .click();
  await expect(table.getByText("Image Name", { exact: true })).toBeVisible();
  await expect(table.getByText("IP Address", { exact: true })).toHaveCount(0);

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(
    table.getByRole("columnheader", { name: "ID", exact: true }),
  ).toBeVisible();
  await expect(
    table.getByRole("columnheader", { name: "Instance Name", exact: true }),
  ).toHaveCount(0);
  await expect(
    table.getByRole("columnheader", { name: "Status", exact: true }),
  ).toHaveCount(0);
});
