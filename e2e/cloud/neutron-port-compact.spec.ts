import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

test.use({ cloudReturnTo: "/networking/ports" });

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

async function filterByEquals(page: Page, field: string, value: string) {
  await page.getByRole("combobox", { name: "Filter", exact: true }).click();
  await page.getByRole("option", { name: field, exact: true }).click();
  await page.getByRole("option", { name: "Equals", exact: true }).click();
  await page.getByPlaceholder("Type value...").fill(value);
  await page
    .getByRole("option", { name: value, exact: true })
    .or(page.getByRole("option", { name: `Use "${value}"`, exact: true }))
    .first()
    .click();
}

test("compact Ports keeps network, fixed IPs, and attachment context accessible", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const table = page.getByRole("table", { name: "ports", exact: true });
  const rows = table.getByRole("row").filter({
    has: page.getByRole("button", { name: /^Details for / }),
  });
  const empty = table.getByText("No ports found.", { exact: true });
  await expect(rows.first().or(empty)).toBeVisible();
  test.skip(await empty.isVisible(), "Requires a project with a port");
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
  expect(href).toMatch(/^\/networking\/ports\/[^/]+$/);
  const toggle = row.getByRole("button", {
    name: `Details for ${label}`,
    exact: true,
  });
  await toggle.press("Enter");
  const details = table.locator(
    `[id="${await toggle.getAttribute("aria-controls")}"]`,
  );
  const field = (name: string) =>
    details.getByText(name, { exact: true }).locator("..").locator("dd");
  await expect(
    details.getByRole("link", { name: label, exact: true }).first(),
  ).toHaveAttribute("href", href);
  await expect(
    details.getByRole("button", { name: "Copy ID", exact: true }),
  ).toBeVisible();
  await expect(field("Network").getByRole("link")).toHaveAttribute(
    "href",
    /^\/networking\/networks\/[^/]+$/,
  );
  await expect(field("Fixed IPs")).not.toBeEmpty();
  await expect(field("Device owner")).not.toBeEmpty();
  for (const width of [320, 390, 720]) {
    await page.setViewportSize({ width, height: 900 });
    await expectCompactFit(table);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(status).toHaveAttribute("aria-sort", "ascending");
  await expect(
    table.getByRole("columnheader", { name: "Fixed IPs", exact: true }),
  ).toBeVisible();
  await page.setViewportSize({ width: 320, height: 900 });
  await toggle.press("Space");
  await expect(toggle).toBeFocused();
  await expect(details).toBeHidden();
  await filterByEquals(page, "Name", label);
  const filtered = rows
    .filter({ has: page.locator(`a[href="${href}"]`) })
    .getByRole("link");
  await expect(filtered).toBeVisible();
  await filtered.click();
  await expect(page).toHaveURL(new RegExp(`${href}$`));
  const title = page.getByRole("heading", { name: label, exact: true });
  await expect
    .poll(() =>
      title.evaluate((element) =>
        Math.max(
          0,
          element.getBoundingClientRect().right -
            document.documentElement.clientWidth,
          element.scrollWidth - element.clientWidth,
        ),
      ),
    )
    .toBe(0);
  await expect(
    page.getByRole("heading", { name: "Port details", exact: true }),
  ).toBeVisible();
});

test("Port detail keeps DNS assignments and DHCP options readable on phones", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const ports = page.getByRole("table", { name: "ports", exact: true });
  const link = ports.getByRole("link").first();
  const emptyList = ports.getByText("No ports found.", { exact: true });
  await expect(link.or(emptyList)).toBeVisible();
  test.skip(await emptyList.isVisible(), "Requires a project with a port");
  await link.click();
  await expect(
    page.getByRole("heading", { name: "Port details", exact: true }),
  ).toBeVisible();

  const collections = [
    {
      name: "DNS assignments",
      table: "DNS assignments",
      summary: "IP address",
      detail: "FQDN",
      copy: "Copy FQDN",
      empty: "No DNS assignments reported.",
    },
    {
      name: "Extra DHCP options",
      table: "extra DHCP options",
      summary: "IP version",
      detail: "Value",
      copy: "Copy DHCP option value",
      empty: "No extra DHCP options configured.",
    },
  ];
  for (const collection of collections) {
    await page.setViewportSize({ width: 320, height: 900 });
    const section = page.getByRole("region", {
      name: collection.name,
      exact: true,
    });
    if (!(await section.isVisible())) continue;
    const table = section.getByRole("table", {
      name: collection.table,
      exact: true,
    });
    const empty = section.getByText(collection.empty, { exact: true });
    await expect(table.or(empty)).toBeVisible();
    if (await empty.isVisible()) continue;

    await expect(
      table.getByRole("columnheader", {
        name: collection.summary,
        exact: true,
      }),
    ).toBeVisible();
    const toggle = table.getByRole("button", { name: /^Details for / }).first();
    await toggle.press("Enter");
    const details = table.locator(
      `[id="${await toggle.getAttribute("aria-controls")}"]`,
    );
    const value = details
      .getByText(collection.detail, { exact: true })
      .locator("..")
      .locator("dd");
    await expect(
      value
        .getByRole("button", { name: collection.copy, exact: true })
        .or(value.getByText(/^(Not reported|Empty value)$/)),
    ).toBeVisible();
    for (const width of [320, 390, 720, 768]) {
      await page.setViewportSize({ width, height: 900 });
      await expectCompactFit(table);
    }
    await toggle.press("Space");
    await expect(details).toBeHidden();
    await expect(toggle).toBeFocused();
  }
});

test("Port detail keeps Placement request groups and copy controls within the viewport", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const ports = page.getByRole("table", { name: "ports", exact: true });
  const link = ports.getByRole("link").first();
  const emptyList = ports.getByText("No ports found.", { exact: true });
  await expect(link.or(emptyList)).toBeVisible();
  test.skip(await emptyList.isVisible(), "Requires a project with a port");
  await link.click();
  await expect(
    page.getByRole("heading", { name: "Port details", exact: true }),
  ).toBeVisible();

  const section = page.getByRole("region", {
    name: "Placement requirements",
    exact: true,
  });
  test.skip(
    !(await section.isVisible()),
    "Requires Placement requirements support or reported data",
  );
  const group = section.locator("details").first();
  const summary = group.locator("summary");
  if (await summary.isVisible()) {
    if ((await group.getAttribute("open")) === null)
      await summary.press("Enter");
    await expect(group).toHaveAttribute("open", "");
    await expect(
      group
        .getByRole("button", { name: /^Copy (trait|resource requirement) / })
        .first(),
    ).toBeVisible();
  } else if (
    await section.getByText("Ungrouped request", { exact: true }).isVisible()
  ) {
    await expect(
      section
        .getByRole("button", { name: /^Copy (trait|resource requirement) / })
        .first(),
    ).toBeVisible();
  }
  for (const width of [320, 390, 720, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect
      .poll(() =>
        section.evaluate((element) =>
          Math.max(
            element.scrollWidth - element.clientWidth,
            document.documentElement.scrollWidth -
              document.documentElement.clientWidth,
          ),
        ),
      )
      .toBe(0);
  }
  if (await summary.isVisible()) {
    await summary.press("Space");
    await expect(group).not.toHaveAttribute("open", "");
    await expect(summary).toBeFocused();
  }
});

test("Port detail keeps fixed addresses and allowed address pairs readable on phones", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const ports = page.getByRole("table", { name: "ports", exact: true });
  const link = ports.getByRole("link").first();
  const emptyList = ports.getByText("No ports found.", { exact: true });
  await expect(link.or(emptyList)).toBeVisible();
  test.skip(await emptyList.isVisible(), "Requires a project with a port");
  await link.click();

  const fixed = page.getByRole("region", {
    name: "Fixed addresses",
    exact: true,
  });
  await expect(fixed).toBeVisible();
  const addresses = fixed.getByRole("table", {
    name: "fixed addresses",
    exact: true,
  });
  if (await addresses.isVisible()) {
    await expect(
      addresses.getByRole("columnheader", { name: "Subnet ID", exact: true }),
    ).toBeVisible();
    await expect(
      addresses
        .getByRole("button", { name: "Copy fixed IP address", exact: true })
        .first(),
    ).toBeVisible();
    const subnetLink = addresses.getByRole("link").first();
    if (await subnetLink.isVisible()) {
      await expect(subnetLink).toHaveAttribute(
        "href",
        /^\/networking\/networks\/[^/]+\?subnet=.+$/,
      );
    }
  }
  const pairs = page.getByRole("region", {
    name: "Allowed address pairs",
    exact: true,
  });
  const pairTable = pairs.getByRole("table", {
    name: "allowed address pairs",
    exact: true,
  });
  if (await pairTable.isVisible()) {
    await expect(
      pairTable.getByRole("columnheader", { name: "MAC address", exact: true }),
    ).toBeVisible();
    await expect(
      pairTable
        .getByRole("button", { name: "Copy allowed address", exact: true })
        .first(),
    ).toBeVisible();
  }
  for (const width of [320, 390, 720, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const table of [addresses, pairTable]) {
      if (!(await table.isVisible())) continue;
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
  }
});

test("Port detail keeps attached security group IDs visible on phones", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const ports = page.getByRole("table", { name: "ports", exact: true });
  const link = ports.getByRole("link").first();
  const emptyList = ports.getByText("No ports found.", { exact: true });
  await expect(link.or(emptyList)).toBeVisible();
  test.skip(await emptyList.isVisible(), "Requires a project with a port");
  await link.click();
  await expect(
    page.getByRole("heading", { name: "Port details", exact: true }),
  ).toBeVisible();

  const section = page.getByRole("region", {
    name: "Security groups",
    exact: true,
  });
  if (!(await section.isVisible())) return;
  const table = section.getByRole("table", {
    name: "attached security groups",
    exact: true,
  });
  const empty = section.getByText(
    /^(No security groups applied\.|Security group attachments were not reported\.)$/,
  );
  await expect(table.or(empty)).toBeVisible();
  if (await empty.isVisible()) return;

  await expect(
    table.getByRole("columnheader", { name: "Group ID", exact: true }),
  ).toBeVisible();
  await expect(
    table
      .getByRole("button", { name: "Copy security group ID", exact: true })
      .first(),
  ).toBeVisible();
  const unresolved = table.getByRole("row").filter({
    has: page.getByText(
      /^(Looking up group\.\.\.|Name unavailable|Lookup unavailable|Not in current catalog)$/,
    ),
  });
  await expect(unresolved.getByRole("link")).toHaveCount(0);
  const groupLink = table.getByRole("link").first();
  if (await groupLink.isVisible()) {
    await expect(groupLink).toHaveAttribute(
      "href",
      /^\/networking\/security-groups\/[^/]+$/,
    );
  }
  for (const width of [320, 390, 720, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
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
});

test("Edit port preserves attached groups and the draft during catalog loading", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const ports = page.getByRole("table", { name: "ports", exact: true });
  const link = ports.getByRole("link").first();
  const emptyList = ports.getByText("No ports found.", { exact: true });
  await expect(link.or(emptyList)).toBeVisible();
  test.skip(await emptyList.isVisible(), "Requires a project with a port");
  const href = (await link.getAttribute("href"))!;
  const reads = Promise.withResolvers<void>();
  const path = new URL(href, page.url()).pathname;
  await page.route(
    (url) => url.pathname === path,
    async (route) => {
      if (
        route.request().method() === "POST" &&
        route.request().headers()["next-action"]
      ) {
        await reads.promise;
      }
      await route.fallback();
    },
  );
  try {
    await page.goto(href);
    await expect(
      page.getByRole("heading", { name: "Port details", exact: true }),
    ).toBeVisible();
    const trigger = page.getByRole("button", {
      name: "Edit port",
      exact: true,
    });
    const table = page.getByRole("table", { name: "attached security groups" });
    const attachedCount = (await table.getByRole("row").count()) - 1;
    test.skip(
      !(await trigger.isVisible()) || attachedCount < 1,
      "Requires an editable port with attached security groups",
    );
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "Edit port", exact: true });
    const picker = dialog.getByRole("group", {
      name: "Security groups",
      exact: true,
    });
    test.skip(!(await picker.isVisible()), "Requires an enabled group picker");
    const pending = picker.getByText("Loading security groups...", {
      exact: true,
    });
    const placeholders = picker.getByRole("checkbox", {
      name: /^Unresolved selected security group /,
      checked: true,
    });
    await expect(pending).toBeVisible();
    await expect(placeholders).toHaveCount(attachedCount);
    await expect(placeholders.first()).toBeDisabled();
    const name = dialog.getByRole("textbox", { name: "Name", exact: true });
    await name.fill("unsaved port draft");
    reads.resolve();
    await expect(pending).toBeHidden();
    await expect(picker.getByRole("checkbox", { checked: true })).toHaveCount(
      attachedCount,
    );
    await expect(name).toHaveValue("unsaved port draft");
    await expect(name).toBeFocused();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(trigger).toBeFocused();
  } finally {
    reads.resolve();
  }
});

test("Create port preserves security drafts when temporarily disabled", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.getByRole("button", { name: "Create port", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Create port", exact: true });
  const security = dialog.getByRole("checkbox", { name: /^Port security/ });
  test.skip(!(await security.isVisible()), "Requires Neutron port security");
  const picker = dialog.getByRole("group", {
    name: "Security groups",
    exact: true,
  });
  const addPair = dialog.getByRole("button", { name: "Add pair", exact: true });
  test.skip(
    !(await picker.isVisible()) || !(await addPair.isVisible()),
    "Requires security groups and allowed address pairs",
  );
  const choice = picker.getByRole("checkbox").first();
  const unavailable = picker.getByText(
    /^(Could not load security groups\.|No security groups available\.)$/,
  );
  await expect(choice.or(unavailable)).toBeVisible();
  test.skip(await unavailable.isVisible(), "Requires a group available to add");
  await choice.press("Space");
  await expect(choice).toBeChecked();
  await addPair.press("Enter");
  const ip = dialog.getByRole("textbox", {
    name: "IP address or CIDR",
    exact: true,
  });
  await ip.fill("192.0.2.31");
  await security.press("Space");
  await expect(picker).toBeHidden();
  await expect(addPair).toBeDisabled();
  await expect(ip).toBeHidden();
  await security.press("Space");
  await expect(choice).toBeChecked();
  await expect(ip).toHaveValue("192.0.2.31");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
});

for (const mode of ["Create port", "Edit port"]) {
  test(`${mode} fits repeatable fields and preserves keyboard focus on phones`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 900 });
    if (mode === "Edit port") {
      const ports = page.getByRole("table", { name: "ports", exact: true });
      const link = ports.getByRole("link").first();
      const empty = ports.getByText("No ports found.", { exact: true });
      await expect(link.or(empty)).toBeVisible();
      test.skip(await empty.isVisible(), "Requires a project with a port");
      await link.click();
      await expect(
        page.getByRole("heading", { name: "Port details", exact: true }),
      ).toBeVisible();
    }

    const trigger = page.getByRole("button", { name: mode, exact: true });
    test.skip(!(await trigger.isVisible()), `Requires access to ${mode}`);
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: mode, exact: true });
    const fields = [
      {
        section: "Allowed address pairs",
        group: "Address pair",
        add: "Add pair",
        remove: "Remove allowed address pair",
        first: "IP address or CIDR",
        second: "MAC address (optional)",
        left: "2001:0db8:0123:4567:89ab:cdef:0123:4566/127",
        right: "fa:16:3e:00:00:28",
      },
      {
        section: "Extra DHCP options",
        group: "DHCP option",
        add: "Add option",
        remove: "Remove DHCP option",
        first: "Option name",
        second: "Option value",
        left: "bootfile-name",
        right: "netboot/configurations/very-long-profile-name/ipxe.efi",
      },
    ];
    let tested = 0;
    for (const field of fields) {
      const section = dialog.getByRole("region", {
        name: field.section,
        exact: true,
      });
      const add = section.getByRole("button", { name: field.add, exact: true });
      if (!(await add.isVisible()) || !(await add.isEnabled())) continue;
      tested++;
      const rows = section.getByRole("group", {
        name: new RegExp(`^${field.group} `),
      });
      const initialCount = await rows.count();
      const firstField = (index: number) =>
        rows
          .nth(index)
          .getByRole("textbox", { name: field.first, exact: true });
      const remove = (index: number) =>
        rows.nth(index).getByRole("button", {
          name: `${field.remove} ${index + 1}`,
          exact: true,
        });

      await add.press("Enter");
      const first = firstField(initialCount);
      const second = rows.nth(initialCount).getByRole("textbox", {
        name: field.second,
        exact: true,
      });
      await expect(first).toBeFocused();
      await first.fill(field.left);
      await second.fill(field.right);
      await expect
        .poll(() =>
          second.evaluate((element) => {
            const row = element.closest("fieldset")!;
            const first = row.querySelector("[data-port-row-focus]")!;
            return (
              Math.abs(
                element.getBoundingClientRect().width -
                  first.getBoundingClientRect().width,
              ) < 1 &&
              element.getBoundingClientRect().top >
                first.getBoundingClientRect().bottom
            );
          }),
        )
        .toBe(true);

      await add.press("Space");
      const next = firstField(initialCount + 1);
      await expect(next).toBeFocused();
      await next.fill(`${field.left}-draft`);
      await remove(initialCount).press("Enter");
      await expect(first).toHaveValue(`${field.left}-draft`);
      await expect(first).toBeFocused();
      await remove(initialCount).press("Space");
      await expect(
        initialCount ? firstField(initialCount - 1) : add,
      ).toBeFocused();
      await expect(rows).toHaveCount(initialCount);
    }
    test.skip(!tested, "Cloud must allow address pairs or DHCP options");
    await expect
      .poll(() =>
        dialog.evaluate((element) => element.scrollWidth - element.clientWidth),
      )
      .toBe(0);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  });
}

test("compact Ports keeps empty and filtered states in view", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const table = page.getByRole("table", { name: "ports", exact: true });
  await expectCompactFit(table);
  await filterByEquals(page, "Name", randomUUID());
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

test("Ports stays usable while a delayed network catalog loads", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const reads = Promise.withResolvers<void>();
  const path = new URL(page.url()).pathname;
  await page.route(
    (url) => url.pathname === path,
    async (route) => {
      if (
        route.request().method() === "POST" &&
        route.request().headers()["next-action"]
      ) {
        await reads.promise;
      }
      await route.fallback();
    },
  );
  try {
    await page.reload();
    const table = page.getByRole("table", { name: "ports", exact: true });
    const link = table.locator('a[href^="/networking/networks/"]').first();
    const empty = table.getByText("No ports found.", { exact: true });
    await expect(link.or(empty)).toBeVisible();
    test.skip(await empty.isVisible(), "Requires a project with a port");
    const href = (await link.getAttribute("href"))!;
    const networkId = href.split("/").at(-1)!;
    await expect(link).toHaveText(networkId);
    await filterByEquals(page, "Network", networkId);
    await expect(
      page.getByRole("button", { name: /^Remove filter: Network Equals / }),
    ).toBeVisible();
    const next = page.getByRole("button", {
      name: "Go to next page",
      exact: true,
    });
    const pageTwo = page.getByRole("button", { name: "Page 2", exact: true });
    const multiplePages = await next.isEnabled();
    if (multiplePages) {
      await next.click();
      await expect(pageTwo).toHaveAttribute("aria-current", "page");
    }

    await page
      .getByRole("button", { name: "Create port", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "Create port",
      exact: true,
    });
    const name = dialog.getByLabel("Name", { exact: true });
    const loading = dialog.getByText("Loading networks...", { exact: true });
    await expect(loading).toBeVisible();
    await name.fill("draft survives a late catalog");
    reads.resolve();
    await expect(loading).toBeHidden();
    await expect(name).toHaveValue("draft survives a late catalog");
    await expect(name).toBeFocused();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    if (multiplePages) {
      await expect(pageTwo).toHaveAttribute("aria-current", "page");
    }
    await expect(table.locator(`a[href="${href}"]`).first()).toBeVisible();
    await expect(
      table.locator(`a[href^="/networking/networks/"]:not([href="${href}"])`),
    ).toHaveCount(0);
  } finally {
    reads.resolve();
  }
});

test("Ports supports filtering by network ID even when names are shown", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const table = page.getByRole("table", { name: "ports", exact: true });
  const links = table.locator('a[href^="/networking/networks/"]');
  const emptyList = table.getByText("No ports found.", { exact: true });
  await expect(links.first().or(emptyList)).toBeVisible();
  test.skip(await emptyList.isVisible(), "Requires a project with a port");

  const href = (await links.first().getAttribute("href"))!;
  const networkId = href.split("/").at(-1)!;
  await filterByEquals(page, "Network", networkId);
  await expect(table.locator(`a[href="${href}"]`).first()).toBeVisible();
  await expect(
    table.locator(`a[href^="/networking/networks/"]:not([href="${href}"])`),
  ).toHaveCount(0);
});

test("compact Ports retains Neutron tag filtering", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const table = page.getByRole("table", { name: "ports", exact: true });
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
    table.getByText("No ports found.", { exact: true }),
  ).toBeVisible();
  await expectCompactFit(table);
});
