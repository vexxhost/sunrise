import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

test.use({ cloudReturnTo: "/networking/networks" });

test.beforeEach(async ({ page }) => {
  const project = process.env.SUNRISE_E2E_CLOUD_NETWORK_PROJECT;
  if (!project) return;

  const trigger = page.getByRole("button", { name: /^Project: / });
  if ((await trigger.getAttribute("aria-label")) !== `Project: ${project}`) {
    await trigger.click();
    await page
      .getByRole("menuitemradio", { name: project, exact: true })
      .click();
    await expect(trigger).toHaveAttribute("aria-label", `Project: ${project}`);
  }
});

async function filterByNetworkId(page: Page, id: string) {
  await page.getByRole("combobox", { name: "Filter", exact: true }).click();
  await page.getByRole("option", { name: "ID", exact: true }).click();
  await page.getByRole("option", { name: "Equals", exact: true }).click();
  await page.getByPlaceholder("Type value...").fill(id);
  await page
    .getByRole("option", { name: id, exact: true })
    .or(page.getByRole("option", { name: `Use "${id}"`, exact: true }))
    .click();
}

async function expectCompactFit(table: Locator) {
  await expect(table).toHaveAttribute("data-layout", "compact");
  await expect
    .poll(() =>
      table.evaluate((element) => {
        const scroll = element.parentElement!;
        return Math.max(
          scroll.scrollWidth - scroll.clientWidth,
          document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        );
      }),
    )
    .toBe(0);
}

test("the compact owned network list keeps subnet details and table state in reach", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const table = page.getByRole("table", { name: "networks", exact: true });
  await expectCompactFit(table);
  const first = table.locator('tbody a[href^="/networking/networks/"]').first();
  const empty = table.getByText("No networks found.", { exact: true });
  await expect(first.or(empty)).toBeVisible();
  test.skip(
    await empty.isVisible(),
    "A project with an owned network is required",
  );

  const href = (await first.getAttribute("href"))!;
  const id = decodeURIComponent(href.split("/").at(-1)!);
  await expect(
    table.getByRole("columnheader", { name: "Name", exact: true }),
  ).toBeVisible();
  const status = table.getByRole("columnheader", {
    name: "Status",
    exact: true,
  });
  await expect(status).toBeVisible();
  await expect(
    table.getByRole("columnheader", { name: "Subnets", exact: true }),
  ).toHaveCount(0);
  const disclosure = table
    .getByRole("row")
    .filter({ has: page.locator(`a[href="${href}"]`) })
    .getByRole("button", { name: /^Details for / });
  await disclosure.press("Enter");
  const details = table.locator(
    `[id="${await disclosure.getAttribute("aria-controls")}"]`,
  );
  await expect(details.getByText("Subnets", { exact: true })).toBeVisible();
  await expect(
    details.getByRole("button", { name: "Copy ID", exact: true }),
  ).toBeVisible();
  await expect(
    details.getByRole("link", { name: id, exact: true }),
  ).toHaveAttribute("href", href);
  for (const width of [320, 390, 720]) {
    await page.setViewportSize({ width, height: 900 });
    await expectCompactFit(table);
  }
  await disclosure.press("Space");
  await expect(disclosure).toBeFocused();
  await expect(details).toBeHidden();
  await filterByNetworkId(page, id);
  await expect(table.locator("tbody tr:visible")).toHaveCount(1);
  await status.getByRole("button").press("Enter");
  await expect(status).toHaveAttribute("aria-sort", "ascending");

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(
    table.getByRole("columnheader", { name: "Subnets", exact: true }),
  ).toBeVisible();
  await expect(status).toHaveAttribute("aria-sort", "ascending");
  await expect(table.locator("tbody tr:visible")).toHaveCount(1);
  await expect(table.locator(`a[href="${href}"]`).first()).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Create network", exact: true }),
  ).toBeVisible();
});

test("the compact shared list keeps the owner and network link available without write controls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page
    .getByRole("navigation", { name: "Network views" })
    .getByRole("link", { name: "Shared networks", exact: true })
    .click();
  const table = page.getByRole("table", {
    name: "shared networks",
    exact: true,
  });
  await expectCompactFit(table);
  await expect(
    page.getByRole("button", { name: "Create network", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Actions", exact: true }),
  ).toHaveCount(0);

  const name = table.locator('tbody a[href^="/networking/networks/"]').first();
  const empty = table.getByText("No shared networks found.", { exact: true });
  await expect(name.or(empty)).toBeVisible();
  test.skip(
    await empty.isVisible(),
    "A shared network from another project is required",
  );
  const href = (await name.getAttribute("href"))!;
  const row = table
    .getByRole("row")
    .filter({ has: page.locator(`a[href="${href}"]`) })
    .filter({ has: page.getByRole("button", { name: /^Details for / }) });
  const disclosure = row.getByRole("button", { name: /^Details for / });
  await disclosure.press("Enter");
  const details = table.locator(
    `[id="${await disclosure.getAttribute("aria-controls")}"]`,
  );
  const owner = details
    .locator("dl > div")
    .filter({ has: page.getByText("Owner project", { exact: true }) })
    .locator("dd");
  await expect(owner).toBeVisible();
  const ownerName = await owner.innerText();
  expect(ownerName.trim()).not.toBe("");
  await expect(row.getByText(ownerName, { exact: true })).toBeVisible();
  await expect(details.getByText("Subnets", { exact: true })).toBeVisible();
  await expect(
    details.getByRole("button", { name: "Copy ID", exact: true }),
  ).toBeVisible();
  await expectCompactFit(table);

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(
    table.getByRole("columnheader", { name: "Owner project", exact: true }),
  ).toBeVisible();
  await expect(
    table
      .getByText(ownerName, { exact: true })
      .filter({ visible: true })
      .first(),
  ).toBeVisible();
  await expect(table.locator(`a[href="${href}"]`).first()).toBeVisible();
});

test("Networks keeps reported subnet IDs, filters, and drafts while details load", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const reads = Promise.withResolvers<void>();
  const pending: Promise<unknown>[] = [];
  const path = new URL(page.url()).pathname;
  await page.route(
    (url) => url.pathname === path,
    async (route) => {
      const request = route.request();
      if (request.method() === "POST" && request.headers()["next-action"]) {
        pending.push(request.response());
        await reads.promise;
      }
      await route.fallback();
    },
  );
  try {
    await page.reload();
    const table = page.getByRole("table", { name: "networks", exact: true });
    const network = table
      .locator('tbody a[href^="/networking/networks/"]')
      .first();
    const empty = table.getByText("No networks found.", { exact: true });
    await expect(network.or(empty)).toBeVisible();
    test.skip(
      await empty.isVisible(),
      "Requires a project with an owned network",
    );
    await expect.poll(() => pending.length).toBeGreaterThan(0);
    const column = table.getByRole("columnheader", {
      name: "Subnets",
      exact: true,
    });
    const index = await column.evaluate(
      (element) => (element as HTMLTableCellElement).cellIndex + 1,
    );
    const uuid = /\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/i;
    const cell = table
      .locator(`tbody td:nth-child(${index})`)
      .filter({ hasText: uuid })
      .first();
    test.skip(!(await cell.isVisible()), "Requires an attached subnet");
    const subnetId = (await cell.innerText()).match(uuid)![0];
    const href = (await cell
      .locator("..")
      .locator('a[href^="/networking/networks/"]')
      .first()
      .getAttribute("href"))!;

    await page.getByRole("combobox", { name: "Filter", exact: true }).click();
    await page.getByRole("option", { name: "Subnets", exact: true }).click();
    await page.getByRole("option", { name: "Equals", exact: true }).click();
    await page.getByPlaceholder("Type value...").fill(subnetId);
    await page
      .getByRole("option", { name: subnetId, exact: true })
      .or(page.getByRole("option", { name: `Use "${subnetId}"`, exact: true }))
      .click();
    const filteredLink = table.locator(`a[href="${href}"]`).first();
    await expect(filteredLink).toBeVisible();

    await page
      .getByRole("button", { name: "Create network", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "Create network",
      exact: true,
    });
    const name = dialog.getByLabel("Name", { exact: true });
    await name.fill("draft survives a late subnet lookup");
    reads.resolve();
    await Promise.all(pending);
    await expect(name).toHaveValue("draft survives a late subnet lookup");
    await expect(name).toBeFocused();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(filteredLink).toBeVisible();
    await expect(
      page.getByRole("button", { name: /^Remove filter: Subnets Equals / }),
    ).toBeVisible();
  } finally {
    reads.resolve();
  }
});

test("clearing a compact network field filter preserves the native Neutron tag", async ({
  page,
}) => {
  const tag = `sunrise-qa-${randomUUID()}`;
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto(`/networking/networks?${new URLSearchParams({ tag })}`);
  const table = page.getByRole("table", { name: "networks", exact: true });
  await expectCompactFit(table);
  const tags = page.getByRole("button", {
    name: "Tag filter, 1 active",
    exact: true,
  });
  test.skip(
    !(await tags.isVisible()),
    "Native network tag filtering is required",
  );
  await expect(
    table.getByText("No networks found.", { exact: true }),
  ).toBeVisible();
  await filterByNetworkId(page, randomUUID());
  await expect(
    table.getByText("No loaded rows match the filters.", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Clear filters", exact: true })
    .press("Enter");
  await expect(
    table.getByText("No networks found.", { exact: true }),
  ).toBeVisible();
  await expect(tags).toBeVisible();
  expect(new URL(page.url()).searchParams.get("tag")).toBe(tag);
});
