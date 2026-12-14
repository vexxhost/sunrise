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
