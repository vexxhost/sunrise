import { randomUUID } from "node:crypto";
import type { Locator } from "@playwright/test";
import { expect, test } from "./fixtures";

test.use({ cloudReturnTo: "/networking/routers" });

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

test("compact Routers keeps gateway information and router detail links", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const table = page.getByRole("table", { name: "routers", exact: true });
  const rows = table.getByRole("row").filter({
    has: page.getByRole("button", { name: /^Details for / }),
  });
  const empty = table.getByText("No routers found.", { exact: true });
  await expect(rows.first().or(empty)).toBeVisible();
  test.skip(await empty.isVisible(), "Requires a project with a router");
  const status = table.getByRole("columnheader", {
    name: "Status",
    exact: true,
  });
  await status.getByRole("button").press("Enter");
  await expect(status).toHaveAttribute("aria-sort", "ascending");
  const row = rows.first();
  await expect(row.getByRole("cell").nth(1)).toHaveText(/\S/);
  const link = row.getByRole("link");
  const href = (await link.getAttribute("href"))!;
  const label = (await link.textContent())!;
  expect(href).toMatch(/^\/networking\/routers\/[^/]+$/);
  const toggle = row.getByRole("button", {
    name: `Details for ${label}`,
    exact: true,
  });
  await toggle.press("Enter");
  const details = table.locator(
    `[id="${await toggle.getAttribute("aria-controls")}"]`,
  );
  await expect(
    details.getByRole("link", { name: label, exact: true }).first(),
  ).toHaveAttribute("href", href);
  await expect(
    details.getByRole("button", { name: "Copy ID", exact: true }),
  ).toBeVisible();
  const gateway = details
    .getByText("External gateway", { exact: true })
    .locator("..")
    .locator("dd");
  const gatewayLink = gateway.getByRole("link");
  if (await gatewayLink.count()) {
    await expect(gatewayLink).toHaveAttribute(
      "href",
      /^\/networking\/networks\/[^/]+$/,
    );
  } else {
    await expect(gateway).toHaveText("Not connected");
  }
  await expect(
    details.getByText("SNAT", { exact: true }).locator("..").locator("dd"),
  ).toHaveText(/^(Enabled|Disabled)$/);
  for (const width of [320, 390, 720]) {
    await page.setViewportSize({ width, height: 900 });
    await expectCompactFit(table);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(status).toHaveAttribute("aria-sort", "ascending");
  await expect(
    table.getByRole("columnheader", { name: "External gateway", exact: true }),
  ).toBeVisible();
  await page.setViewportSize({ width: 320, height: 900 });
  await toggle.press("Space");
  await expect(toggle).toBeFocused();
  await expect(details).toBeHidden();
  await link.click();
  await expect(page).toHaveURL(new RegExp(`${href}$`));
  const title = page.getByRole("heading", { name: label, exact: true });
  await expect
    .poll(() =>
      title.evaluate((element) =>
        Math.max(
          0,
          element.getBoundingClientRect().right -
            document.documentElement.clientWidth,
        ),
      ),
    )
    .toBe(0);
  await expect(
    page.getByRole("heading", { name: "Subnet interfaces", exact: true }),
  ).toBeVisible();
});

test("compact Routers keeps empty and filtered states in view", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const table = page.getByRole("table", { name: "routers", exact: true });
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

test("Routers keeps gateway links, filters, and drafts while names load", async ({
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
    const table = page.getByRole("table", { name: "routers", exact: true });
    const router = table.locator('a[href^="/networking/routers/"]').first();
    const empty = table.getByText("No routers found.", { exact: true });
    await expect(router.or(empty)).toBeVisible();
    test.skip(await empty.isVisible(), "Requires a project with a router");
    const link = table.locator('a[href^="/networking/networks/"]').first();
    test.skip(!(await link.isVisible()), "Requires a visible external gateway");
    const href = (await link.getAttribute("href"))!;
    const networkId = href.split("/").at(-1)!;
    await expect(link).toHaveText(networkId);
    await page.getByRole("combobox", { name: "Filter", exact: true }).click();
    await page
      .getByRole("option", { name: "External gateway", exact: true })
      .click();
    await page.getByRole("option", { name: "Equals", exact: true }).click();
    await page.getByPlaceholder("Type value...").fill(networkId);
    await page.getByRole("option", { name: networkId, exact: true }).click();
    const filteredLink = table.locator(`a[href="${href}"]`).first();
    await expect(filteredLink).toBeVisible();

    await page
      .getByRole("button", { name: "Create router", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "Create router",
      exact: true,
    });
    const name = dialog.getByLabel("Name", { exact: true });
    await name.fill("draft survives a late gateway lookup");
    reads.resolve();
    await Promise.all(pending);
    await expect(name).toHaveValue("draft survives a late gateway lookup");
    await expect(name).toBeFocused();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(filteredLink).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: /^Remove filter: External gateway Equals /,
      }),
    ).toBeVisible();
  } finally {
    reads.resolve();
  }
});

test("compact Subnet interfaces keeps its port links and disconnect actions", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const routers = page.getByRole("table", { name: "routers", exact: true });
  const links = routers.getByRole("link");
  const emptyList = routers.getByText("No routers found.", { exact: true });
  await expect(links.first().or(emptyList)).toBeVisible();
  test.skip(await emptyList.isVisible(), "Requires a project with a router");
  await links.first().click();

  const section = page.getByRole("region", { name: "Subnet interfaces" });
  const table = section.getByRole("table", { name: "subnet interfaces" });
  const empty = section.getByText(
    "No project subnets are connected to this router.",
  );
  await expect(table.or(empty)).toBeVisible();
  test.skip(
    await empty.isVisible(),
    "Requires an attached subnet interface on the first router",
  );
  const toggle = table.getByRole("button", { name: /^Details for / }).first();
  await toggle.press("Enter");
  const details = table.locator(
    `[id="${await toggle.getAttribute("aria-controls")}"]`,
  );
  await expect(
    details.getByText("Port", { exact: true }).locator("..").getByRole("link"),
  ).toHaveAttribute("href", /^\/networking\/ports\/[^/]+$/);
  const disconnect = details.getByRole("button", {
    name: /^Disconnect subnet /,
  });
  await expect(
    disconnect.or(details.getByText("Read-only", { exact: true })),
  ).toBeVisible();
  if (await disconnect.isVisible()) {
    await disconnect.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Disconnect subnet?" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(disconnect).toBeFocused();
  }
  for (const width of [320, 390, 720]) {
    await page.setViewportSize({ width, height: 900 });
    await expectCompactFit(table);
  }
});

test("compact Static routes keeps addresses and permitted actions reachable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const routers = page.getByRole("table", { name: "routers", exact: true });
  const link = routers.getByRole("link").first();
  const emptyList = routers.getByText("No routers found.", { exact: true });
  await expect(link.or(emptyList)).toBeVisible();
  test.skip(await emptyList.isVisible(), "Requires a project with a router");
  await link.click();

  const section = page.getByRole("region", { name: "Static routes" });
  const table = section.getByRole("table", { name: "static routes" });
  const empty = section.getByText(
    "No static routes are configured on this router.",
  );
  await expect(table.or(empty)).toBeVisible();
  const add = section.getByRole("button", { name: "Add route", exact: true });
  if (await add.isVisible()) {
    await add.press("Enter");
    const dialog = page.getByRole("dialog", {
      name: "Add static route",
      exact: true,
    });
    await expect(
      dialog.getByRole("button", { name: "Add route", exact: true }),
    ).toBeDisabled();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(add).toBeFocused();
  }
  if (await empty.isVisible()) return;

  const row = table
    .getByRole("row")
    .filter({
      has: page.getByRole("button", { name: /^Details for / }),
    })
    .first();
  const toggle = row.getByRole("button", { name: /^Details for / });
  const destination = row.getByRole("cell").nth(0);
  const nextHop = row.getByRole("cell").nth(1);
  await expect(destination).toHaveText(/\S/);
  await expect(nextHop).toHaveText(/\S/);
  await toggle.press("Enter");
  const details = table.locator(
    `[id="${await toggle.getAttribute("aria-controls")}"]`,
  );
  const edit = details.getByRole("button", { name: /^Edit route / });
  await expect(
    edit.or(details.getByText("Read-only", { exact: true })),
  ).toBeVisible();
  if (await edit.isVisible()) {
    const destinationValue = await destination.innerText();
    const nextHopValue = await nextHop.innerText();
    await edit.press("Enter");
    const dialog = page.getByRole("dialog", {
      name: "Edit static route",
      exact: true,
    });
    await expect(dialog.getByLabel("Destination")).toHaveValue(
      destinationValue,
    );
    await expect(dialog.getByLabel("Next hop")).toHaveValue(nextHopValue);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(edit).toBeFocused();
    const remove = details.getByRole("button", { name: /^Remove route / });
    await remove.press("Enter");
    const confirm = page.getByRole("dialog", {
      name: "Remove static route?",
      exact: true,
    });
    await expect(confirm).toBeVisible();
    await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(remove).toBeFocused();
  }
  for (const width of [320, 390, 720]) {
    await page.setViewportSize({ width, height: 900 });
    await expectCompactFit(table);
  }
});

test("compact External gateways keeps gateway details and eligible removal reachable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const routers = page.getByRole("table", { name: "routers", exact: true });
  const link = routers.getByRole("link").first();
  const emptyList = routers.getByText("No routers found.", { exact: true });
  await expect(link.or(emptyList)).toBeVisible();
  test.skip(await emptyList.isVisible(), "Requires a project with a router");
  await link.click();

  const section = page.getByRole("region", {
    name: "External gateways",
    exact: true,
  });
  const table = section.getByRole("table", {
    name: "external gateways",
    exact: true,
  });
  const empty = section.getByText(
    "No external gateways are configured on this router.",
    { exact: true },
  );
  await expect(table.or(empty)).toBeVisible();
  if (await empty.isVisible()) return;

  const primary = table
    .getByRole("row")
    .filter({
      has: page.getByText("Primary", { exact: true }),
    })
    .first();
  await expect(primary.getByRole("cell").nth(1)).toHaveText(/\S/);
  const toggle = primary.getByRole("button", { name: /^Details for / });
  await toggle.press("Enter");
  const details = table.locator(
    `[id="${await toggle.getAttribute("aria-controls")}"]`,
  );
  await expect(
    details.getByText("SNAT", { exact: true }).locator("..").locator("dd"),
  ).toHaveText(/^(Enabled|Disabled)$/);
  await expect(
    details.getByRole("button", { name: "Copy network ID", exact: true }),
  ).toBeVisible();
  const remove = details.getByRole("button", {
    name: /^Remove external gateway /,
  });
  const unavailable = details.getByText(
    /^(Read-only|Neutron cannot identify this gateway for removal)/,
  );
  await expect(remove.or(unavailable)).toBeVisible();
  if (await remove.isVisible()) {
    await remove.press("Enter");
    const dialog = page.getByRole("dialog", {
      name: "Remove external gateway?",
      exact: true,
    });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(remove).toBeFocused();
  }
  for (const width of [320, 390, 720, 768, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await expectCompactFit(table);
  }
});

test("compact Conntrack helpers keeps the port, protocol and actions reachable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const routers = page.getByRole("table", { name: "routers", exact: true });
  const link = routers.getByRole("link").first();
  const emptyList = routers.getByText("No routers found.", { exact: true });
  await expect(link.or(emptyList)).toBeVisible();
  test.skip(await emptyList.isVisible(), "Requires a project with a router");
  await link.click();

  const section = page.getByRole("region", {
    name: "Conntrack helpers",
    exact: true,
  });
  const table = section.getByRole("table", {
    name: "conntrack helpers",
    exact: true,
  });
  const empty = section.getByText(
    "No conntrack helpers are configured on this router.",
    { exact: true },
  );
  const unavailable = section.getByText(
    /^(Conntrack helpers unavailable|Read-only context|Conntrack helpers could not be loaded)$/,
  );
  const add = section.getByRole("button", { name: "Add helper", exact: true });
  await expect(table.or(empty).or(unavailable)).toBeVisible();
  if (await unavailable.isVisible()) {
    await expect(table).toBeHidden();
    if (await add.isVisible()) await expect(add).toBeDisabled();
    return;
  }
  await add.press("Enter");
  const addDialog = page.getByRole("dialog", {
    name: "Add conntrack helper",
    exact: true,
  });
  await expect(
    addDialog.getByRole("button", { name: "Add helper", exact: true }),
  ).toBeDisabled();
  await addDialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(add).toBeFocused();
  if (await empty.isVisible()) return;

  const row = table
    .getByRole("row")
    .filter({
      has: page.getByRole("button", { name: /^Details for / }),
    })
    .first();
  const endpoint = row.getByRole("cell").nth(1);
  await expect(endpoint).toHaveText(
    /^\d+ \/ (?:DCCP|ICMP|IPv6 ICMP|SCTP|TCP|UDP)$/,
  );
  const [port, protocol] = (await endpoint.innerText()).split(" / ");
  const toggle = row.getByRole("button", { name: /^Details for / });
  await toggle.press("Enter");
  const details = table.locator(
    `[id="${await toggle.getAttribute("aria-controls")}"]`,
  );
  const helper = await details.locator("dd").first().innerText();
  const edit = details.getByRole("button", { name: /^Edit conntrack helper / });
  await edit.press("Enter");
  const editDialog = page.getByRole("dialog", {
    name: "Edit conntrack helper",
    exact: true,
  });
  await expect(editDialog.getByLabel("Helper", { exact: true })).toHaveValue(
    helper,
  );
  await expect(
    editDialog.getByRole("spinbutton", { name: "Port" }),
  ).toHaveValue(port);
  await expect(
    editDialog.getByRole("combobox", { name: "Protocol" }),
  ).toHaveText(protocol);
  await editDialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(edit).toBeFocused();

  const remove = details.getByRole("button", {
    name: /^Delete conntrack helper /,
  });
  await remove.press("Enter");
  const confirm = page.getByRole("dialog", {
    name: "Delete conntrack helper?",
    exact: true,
  });
  await expect(
    confirm.getByText(`${port} / ${protocol}`, { exact: true }),
  ).toBeVisible();
  await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(remove).toBeFocused();
  for (const width of [320, 390, 720, 768]) {
    await page.setViewportSize({ width, height: 900 });
    await expectCompactFit(table);
  }
});

test("compact Routers retains Neutron tag filtering", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const table = page.getByRole("table", { name: "routers", exact: true });
  await expectCompactFit(table);
  const filter = page.getByRole("button", { name: "Tag filter", exact: true });
  test.skip(
    !(await filter.isVisible()),
    "Neutron tag filtering is unavailable",
  );
  await filter.click();
  await page
    .getByRole("textbox", { name: "Tag", exact: true })
    .fill(`qa:${randomUUID()}`);
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Tag filter, 1 active", exact: true }),
  ).toBeVisible();
  await expect(
    table.getByText("No routers found.", { exact: true }),
  ).toBeVisible();
  await expectCompactFit(table);
});
