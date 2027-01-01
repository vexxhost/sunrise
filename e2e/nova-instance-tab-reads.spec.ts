import { expect, test } from "./fixtures";
import { projectId, regionId } from "./support/fake-block-storage.mjs";
import { signInToLocalFixture } from "./support/local-session";

test("instance tabs read only their own catalogs and share the Overview Nova discovery", async ({
  baseURL,
  context,
  page,
  request,
}) => {
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 390, height: 900 });
  const reads = async () => {
    const response = await request.get(
      "http://127.0.0.1:18888/fixture-instance-detail-reads",
    );
    expect(response.ok()).toBe(true);
    return response.json() as Promise<{
      flavors: number;
      computeDiscovery: number;
      networkDiscovery: number;
      networkCatalog: number;
      externalNetworks: number;
      attachedNetworks: number;
    }>;
  };
  const before = await reads();
  await page.goto(
    "/compute/instances/d7cd477a-f9a2-4f3d-bd1f-84dba2d87103/action-log",
  );
  await expect(
    page.getByRole("table", { name: "Activity history" }),
  ).toBeVisible();
  expect(await reads()).toEqual(before);

  await page.getByRole("tab", { name: "Console" }).click();
  await expect(
    page.getByRole("button", { name: "Launch console" }),
  ).toBeVisible();
  expect(await reads()).toEqual(before);

  await page.getByRole("tab", { name: "Networking" }).click();
  await expect(
    page.getByRole("heading", { name: "Floating IPs", exact: true }),
  ).toBeVisible();
  const interfaces = page.getByRole("table", {
    name: "instance interfaces",
    exact: true,
  });
  await interfaces
    .getByRole("button", { name: "Details for private-a" })
    .click();
  await expect(
    page
      .getByRole("link", { name: "Private fixture network", exact: true })
      .first(),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "203.0.113.10", exact: true }),
  ).toBeVisible();
  await interfaces
    .getByRole("button", { name: "Details for unverified" })
    .click();
  await expect(
    interfaces.getByText("c6ed46d9-60c3-4fdb-bd82-6bf0b8d29103", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", {
      name: "c6ed46d9-60c3-4fdb-bd82-6bf0b8d29103",
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(
    page.getByText(/Some attached networks could not be verified/),
  ).toBeVisible();
  const networking = {
    ...before,
    networkDiscovery: before.networkDiscovery + 1,
    attachedNetworks: before.attachedNetworks + 3,
  };
  await expect.poll(reads).toEqual(networking);

  await page
    .getByRole("button", { name: "Associate Floating IP", exact: true })
    .click();
  const association = page.getByRole("dialog", {
    name: "Associate Floating IP",
  });
  await association
    .getByRole("combobox", { name: "Instance port and fixed IP" })
    .click();
  await expect(page.getByRole("option")).toHaveText([
    "Private fixture network / private-a (192.0.2.10)",
    "Private fixture network / private-b (192.0.2.11)",
  ]);
  await page.keyboard.press("Escape");
  await association
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  const associationCatalog = {
    ...networking,
    externalNetworks: before.externalNetworks + 1,
  };
  await expect.poll(reads).toEqual(associationCatalog);

  await page
    .getByRole("button", { name: "Attach interface", exact: true })
    .click();
  const attach = page.getByRole("dialog", { name: "Attach interface" });
  await expect(
    attach.getByRole("combobox", { name: "Network", exact: true }),
  ).toBeEnabled();
  const attachCatalog = {
    ...associationCatalog,
    networkCatalog: before.networkCatalog + 1,
  };
  await expect.poll(reads).toEqual(attachCatalog);
  await attach.getByRole("button", { name: "Cancel", exact: true }).click();

  await page.getByRole("tab", { name: "Overview" }).click();
  await expect(
    page.getByText("fixture-instance", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Fixture data disk", exact: true }),
  ).toBeVisible();
  await expect.poll(reads).toEqual({
    ...attachCatalog,
    flavors: before.flavors + 1,
    computeDiscovery: before.computeDiscovery + 1,
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
});

test("the Nova Floating IP link opens its scoped address with a matching port link", async ({
  baseURL,
  context,
  page,
}) => {
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto(
    "/compute/instances/d7cd477a-f9a2-4f3d-bd1f-84dba2d87103/interfaces",
  );
  const scopeQuery = new URLSearchParams({
    project: projectId,
    region: regionId,
  });
  const floatingIp = page.getByRole("link", {
    name: "203.0.113.10",
    exact: true,
  });
  const addressHref = `/networking/floating-ips/c6ed46d9-60c3-4fdb-bd82-6bf0b8d29301?${scopeQuery}`;
  const portHref = `/networking/ports/c6ed46d9-60c3-4fdb-bd82-6bf0b8d29204?${scopeQuery}`;
  await expect(floatingIp).toHaveAttribute("href", addressHref);
  const binding = page.getByRole("row").filter({ has: floatingIp });
  await expect(
    binding.getByRole("link", { name: /unverified/ }),
  ).toHaveAttribute("href", portHref);
  await floatingIp.press("Enter");
  await expect(page).toHaveURL(addressHref);
  await expect(
    page.getByRole("heading", { name: "203.0.113.10", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "unverified", exact: true }),
  ).toHaveAttribute("href", portHref);
  await expect(
    page.getByRole("link", {
      name: "c6ed46d9-60c3-4fdb-bd82-6bf0b8d29204",
      exact: true,
    }),
  ).toHaveAttribute("href", portHref);
});
