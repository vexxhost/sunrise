import { expect, test } from "./fixtures";

test.use({ cloudReturnTo: "/networking/networks" });

test("the Network detail subnet link focuses and expands its row at phone widths", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const networks = page.getByRole("table", { name: "networks", exact: true });
  const firstNetwork = networks
    .locator('tbody a[href^="/networking/networks/"]')
    .first();
  const noNetworks = networks.getByText("No networks found.", { exact: true });
  await expect(firstNetwork.or(noNetworks)).toBeVisible();
  test.skip(await noNetworks.isVisible(), "Requires an owned network");
  await firstNetwork.click();

  const table = page.getByRole("table", { name: "subnets", exact: true });
  const empty = page.getByText(
    "No address space has been defined for this network.",
    { exact: true },
  );
  await expect(table.or(empty)).toBeVisible();
  test.skip(await empty.isVisible(), "Requires a network with a subnet");
  await expect(table).toHaveAttribute("data-layout", "compact");
  const link = table.locator('tbody a[href*="?subnet="]').first();
  const href = (await link.getAttribute("href"))!;
  await link.click();
  await expect
    .poll(() => new URL(page.url()).pathname + new URL(page.url()).search)
    .toBe(href);
  const current = table.locator('tr[aria-current="true"]');
  await expect(current).toBeFocused();
  const disclosure = current.getByRole("button", { name: /^Details for / });
  await expect(disclosure).toHaveAttribute("aria-expanded", "true");
  const details = table.locator(
    `[id="${await disclosure.getAttribute("aria-controls")}"]`,
  );
  for (const label of [
    "Allocation pools",
    "DNS servers",
    "Routers",
    "DHCP",
    "Actions",
  ]) {
    await expect(details.getByText(label, { exact: true })).toBeVisible();
  }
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
  await disclosure.press("Space");
  await expect(details).toBeHidden();
  await expect(disclosure).toBeFocused();
});

test("Network IP capacity shows available addresses and exact subnet details on phones", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const networks = page.getByRole("table", { name: "networks", exact: true });
  const network = networks
    .locator('tbody a[href^="/networking/networks/"]')
    .first();
  const noNetworks = networks.getByText("No networks found.", { exact: true });
  await expect(network.or(noNetworks)).toBeVisible();
  test.skip(await noNetworks.isVisible(), "Requires an owned network");
  await network.click();

  await expect(
    page.getByRole("heading", { name: "Subnets", exact: true }),
  ).toBeVisible();
  const heading = page.getByRole("heading", {
    name: "IP capacity",
    exact: true,
  });
  test.skip(
    !(await heading.isVisible()),
    "Requires the Neutron IP availability extension",
  );
  const section = page.getByRole("region", {
    name: "IP capacity",
    exact: true,
  });
  const unavailable = page.getByText("IP availability could not be loaded.", {
    exact: true,
  });
  await expect(section.or(unavailable)).toBeVisible();
  test.skip(
    await unavailable.isVisible(),
    "IP availability could not be loaded",
  );
  const table = section.getByRole("table", {
    name: "subnet IP capacities",
    exact: true,
  });
  const empty = section.getByText(
    /^(No subnet capacity data was reported\.|Policy restricted|Unavailable)$/,
  );
  await expect(table.or(empty)).toBeVisible();
  if (await empty.isVisible()) return;

  const row = table
    .getByRole("row")
    .filter({
      has: page.getByRole("button", { name: /^Details for / }),
    })
    .first();
  const count = /^\d{1,3}(?:,\d{3})*$/;
  await expect(row.getByRole("cell").nth(1)).toHaveText(count);
  const toggle = row.getByRole("button", { name: /^Details for / });
  await toggle.press("Enter");
  const details = table.locator(
    `[id="${await toggle.getAttribute("aria-controls")}"]`,
  );
  const field = (label: string) =>
    details.getByText(label, { exact: true }).locator("..").locator("dd");
  await expect(field("CIDR")).toHaveText(/\S+\/\d+/);
  await expect(field("Version")).toHaveText(/^IPv[46]$/);
  await expect(field("Capacity")).toHaveText(count);
  await expect(field("Allocated")).toHaveText(count);

  for (const width of [320, 390, 720, 768, 1024]) {
    await page.setViewportSize({ width, height: 900 });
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
});

test("a subnet edit draft survives loading its pool reference", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const networks = page.getByRole("table", { name: "networks", exact: true });
  const network = networks
    .locator('tbody a[href^="/networking/networks/"]')
    .first();
  const noNetworks = networks.getByText("No networks found.", { exact: true });
  await expect(network.or(noNetworks)).toBeVisible();
  test.skip(await noNetworks.isVisible(), "Requires an owned network");
  await network.click();

  const table = page.getByRole("table", { name: "subnets", exact: true });
  const empty = page.getByText(
    "No address space has been defined for this network.",
    { exact: true },
  );
  await expect(table.or(empty)).toBeVisible();
  test.skip(await empty.isVisible(), "Requires a network with a subnet");
  await expect(table.getByText("Loading...", { exact: true })).toHaveCount(0);
  const pool = table.locator('a[href^="/networking/subnet-pools/"]').first();
  test.skip(
    (await pool.count()) === 0,
    "Requires a subnet with a readable pool reference",
  );

  const row = table
    .getByRole("row")
    .filter({
      has: page.locator('a[href^="/networking/subnet-pools/"]'),
    })
    .first();
  const href = (await row.locator('a[href*="?subnet="]').getAttribute("href"))!;
  const poolHref = (await row
    .locator('a[href^="/networking/subnet-pools/"]')
    .getAttribute("href"))!;
  const edit = row.getByRole("button", { name: /^Edit subnet / });
  test.skip((await edit.count()) === 0, "Requires an owned subnet");
  const path = new URL(href, page.url()).pathname;

  // Hold the background Server Action reads until the user has typed a draft.
  const reads = Promise.withResolvers<void>();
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
      table.getByText("Loading...", { exact: true }).first(),
    ).toBeVisible();
    const trigger = table
      .locator('tr[aria-current="true"]')
      .getByRole("button", { name: /^Edit subnet / });
    await trigger.click();
    const dialog = page.getByRole("dialog", {
      name: "Edit subnet",
      exact: true,
    });
    const name = dialog.getByRole("textbox", { name: "Name", exact: true });
    await name.fill("unsaved subnet draft");
    reads.resolve();
    await expect(page.locator(`a[href="${poolHref}"]`).first()).toBeAttached();
    await expect(name).toHaveValue("unsaved subnet draft");
    await expect(name).toBeFocused();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(trigger).toBeFocused();
  } finally {
    reads.resolve();
  }
});
