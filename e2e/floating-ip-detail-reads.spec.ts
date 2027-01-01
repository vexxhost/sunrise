import type { APIRequestContext } from "@playwright/test";
import { expect, test } from "./fixtures";
import { projectId, regionId } from "./support/fake-block-storage.mjs";
import {
  associatedFloatingIpId,
  directlyAttachedPortId,
  editableFloatingIpId,
  forwardedFloatingIpId,
  foreignFloatingIpId,
  foreignPortId,
  forwardingPortId,
  unavailableFloatingIpId,
  unreadablePortId,
} from "./support/fake-floating-ip-details.mjs";
import { signInToLocalFixture } from "./support/local-session";

type Reads = {
  associated: number;
  forwarding: number;
  unreadable: number;
  ports: number;
  externalNetworks: number;
  writes: number;
};

async function reads(request: APIRequestContext) {
  const response = await request.get(
    "http://127.0.0.1:18888/fixture-floating-ip-detail-reads",
  );
  expect(response.ok()).toBe(true);
  return response.json() as Promise<Reads>;
}

function scoped(path: string) {
  return `${path}?${new URLSearchParams({ project: projectId, region: regionId })}`;
}

test("an associated floating IP reads only its port until the association editor opens", async ({
  baseURL,
  context,
  page,
  request,
}) => {
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 390, height: 900 });
  const before = await reads(request);
  await page.goto(`/networking/floating-ips/${associatedFloatingIpId}`);
  await expect(
    page.getByRole("link", { name: "fixture-associated-port", exact: true }),
  ).toHaveAttribute(
    "href",
    scoped(`/networking/ports/${directlyAttachedPortId}`),
  );
  await expect(
    page.getByText("No port forwarding rules are configured."),
  ).toBeVisible();
  const pageReads = { ...before, associated: before.associated + 1 };
  expect(await reads(request)).toEqual(pageReads);

  const failure = await request.post(
    "http://127.0.0.1:18888/fixture-fail-next-floating-ip-targets",
    { data: {} },
  );
  expect(failure.ok()).toBe(true);
  const trigger = page.getByRole("button", {
    name: "Change association",
    exact: true,
  });
  await trigger.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Floating IP association" });
  const port = dialog.getByRole("combobox", { name: "Port", exact: true });
  const update = dialog.getByRole("button", { name: "Update association" });
  await expect(
    dialog.getByText("Could not load eligible internal targets."),
  ).toBeVisible();
  await expect(port).toBeDisabled();
  await expect(update).toBeDisabled();
  await expect
    .poll(() => reads(request))
    .toEqual({
      ...pageReads,
      ports: before.ports + 1,
      externalNetworks: before.externalNetworks + 1,
    });

  await dialog.getByRole("button", { name: "Retry targets" }).click();
  await expect(port).toBeEnabled();
  await expect(port).toContainText("fixture-associated-port");
  await port.click();
  await expect(
    page.getByRole("option", { name: "Not associated", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("option", { name: /fixture-external-port/ }),
  ).toHaveCount(0);
  await page.getByRole("option", { name: /fixture-forwarding-port/ }).click();
  await expect(port).toContainText("fixture-forwarding-port");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(trigger).toBeFocused();
  await trigger.press("Enter");
  await expect(port).toContainText("fixture-associated-port");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(await reads(request)).toEqual({
    ...pageReads,
    ports: before.ports + 2,
    externalNetworks: before.externalNetworks + 2,
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
});

test("forwarding rows share exact target reads and load catalogs only for add or edit", async ({
  baseURL,
  context,
  page,
  request,
}) => {
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 390, height: 900 });
  const before = await reads(request);
  await page.goto(`/networking/floating-ips/${forwardedFloatingIpId}`);
  const rules = page.getByRole("table", { name: "port forwarding rules" });
  for (const publicPort of [10200, 10201, 10202]) {
    await rules
      .getByRole("button", {
        name: `Details for TCP 203.0.113.22:${publicPort}`,
      })
      .click();
  }
  const targetLinks = rules.getByRole("link", {
    name: "fixture-forwarding-port",
    exact: true,
  });
  await expect(targetLinks).toHaveCount(2);
  await expect(targetLinks.first()).toHaveAttribute(
    "href",
    scoped(`/networking/ports/${forwardingPortId}`),
  );
  await expect(
    rules.getByText(unreadablePortId, { exact: true }),
  ).toBeVisible();
  await expect(
    rules.getByRole("link", { name: unreadablePortId, exact: true }),
  ).toHaveCount(0);
  const pageReads = {
    ...before,
    forwarding: before.forwarding + 1,
    unreadable: before.unreadable + 1,
  };
  expect(await reads(request)).toEqual(pageReads);

  await rules
    .getByRole("button", {
      name: "Delete forwarding rule TCP 203.0.113.22:10200",
    })
    .click();
  await page
    .getByRole("dialog", { name: "Delete forwarding rule?" })
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  expect(await reads(request)).toEqual(pageReads);

  await rules
    .getByRole("button", {
      name: "Edit forwarding rule TCP 203.0.113.22:10200",
    })
    .click();
  const edit = page.getByRole("dialog", { name: "Edit forwarding rule" });
  await expect(
    edit.getByRole("combobox", { name: "Internal target" }),
  ).toContainText("fixture-forwarding-port");
  await expect(
    edit.getByRole("button", { name: "Save changes" }),
  ).toBeEnabled();
  await edit.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page
    .getByRole("region", { name: "Port forwarding", exact: true })
    .getByRole("button", { name: "Add rule", exact: true })
    .click();
  const add = page.getByRole("dialog", { name: "Add forwarding rule" });
  await expect(
    add.getByRole("combobox", { name: "Internal target" }),
  ).toBeEnabled();
  await expect(
    add.getByRole("button", { name: "Add rule", exact: true }),
  ).toBeDisabled();
  await add.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(await reads(request)).toEqual({
    ...pageReads,
    ports: before.ports + 1,
    externalNetworks: before.externalNetworks + 1,
  });
});

test("a denied associated port leaves a copyable ID and no broken link", async ({
  baseURL,
  context,
  page,
  request,
}) => {
  await signInToLocalFixture(context, baseURL);
  const before = await reads(request);
  await page.goto(`/networking/floating-ips/${unavailableFloatingIpId}`);
  await expect(
    page.getByText("Port unavailable", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(unreadablePortId, { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Copy port ID" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: unreadablePortId, exact: true }),
  ).toHaveCount(0);
  expect(await reads(request)).toEqual({
    ...before,
    unreadable: before.unreadable + 1,
  });
});

test("floating IP edits preserve the attachment and a stale release never writes", async ({
  baseURL,
  context,
  page,
  request,
}) => {
  const fixture = "http://127.0.0.1:18888";
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto(`/networking/floating-ips/${editableFloatingIpId}`);
  const edit = page.getByRole("button", { name: "Edit floating IP" });
  await edit.click();
  const dialog = page.getByRole("dialog", { name: "Edit floating IP" });
  await dialog
    .getByRole("textbox", { name: "Description" })
    .fill("Fixture egress");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Fixture egress", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("link", { name: "fixture-associated-port", exact: true }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Change association" }).click();
  const associate = page.getByRole("dialog", {
    name: "Floating IP association",
  });
  await associate.getByRole("combobox", { name: "Port", exact: true }).click();
  await page.getByRole("option", { name: /fixture-forwarding-port/ }).click();
  await associate.getByRole("button", { name: "Update association" }).click();
  await expect(associate).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "fixture-forwarding-port", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Fixture egress", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Release", exact: true }).click();
  const release = page.getByRole("dialog", { name: "Release floating IP?" });
  const bump = await request.post(
    `${fixture}/fixture-change-editable-floating-ip`,
    { data: {} },
  );
  expect(bump.ok()).toBe(true);
  const confirm = release.getByRole("button", { name: "Release address" });
  await confirm.click();
  await expect(release.getByText(/This floating IP changed/)).toBeVisible();
  await expect(confirm).toBeDisabled();
  await release.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(
    page.getByText("Changed by another operator", { exact: true }),
  ).toBeVisible();

  const writes = await request.get(`${fixture}/fixture-editable-floating-ip`);
  expect(writes.ok()).toBe(true);
  expect((await writes.json()).detailWrites).toEqual([
    {
      method: "PUT",
      ifMatch: '"revision_number=1"',
      body: {
        floatingip: {
          description: "Fixture egress",
          port_id: directlyAttachedPortId,
          fixed_ip_address: "192.0.2.21",
        },
      },
    },
    {
      method: "PUT",
      ifMatch: '"revision_number=2"',
      body: {
        floatingip: {
          port_id: forwardingPortId,
          fixed_ip_address: "192.0.2.22",
        },
      },
    },
  ]);
});

test("attachment links from another project stop before reading the port or address", async ({
  baseURL,
  context,
  page,
  request,
}) => {
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 390, height: 900 });
  const addressHref = scoped(
    `/networking/floating-ips/${associatedFloatingIpId}`,
  );
  await page.goto(addressHref);
  const port = page.getByRole("link", {
    name: "fixture-associated-port",
    exact: true,
  });
  await expect(port).toHaveAttribute(
    "href",
    scoped(`/networking/ports/${directlyAttachedPortId}`),
  );
  const portHref = (await port.getAttribute("href"))!;
  const exactReads = async () => {
    const response = await request.get(
      "http://127.0.0.1:18888/fixture-floating-ip-exact-reads",
    );
    expect(response.ok()).toBe(true);
    return response.json();
  };
  const initialAddressReads = await exactReads();
  const initialPortReads = await reads(request);

  await signInToLocalFixture(context, baseURL, "transfer-recipient");
  await page.goto(portHref);
  await expect(
    page.getByRole("heading", { name: "Port unavailable" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Back to ports" }),
  ).toHaveAttribute("href", "/networking/ports");
  await page.goto(addressHref);
  await expect(
    page.getByText("This link belongs to a different project or region."),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Back to floating IPs" }),
  ).toHaveAttribute("href", "/networking/floating-ips");
  await expect(
    page.getByText("203.0.113.21", { exact: true }),
  ).not.toBeVisible();
  expect(await exactReads()).toBe(initialAddressReads);
  expect(await reads(request)).toEqual(initialPortReads);

  await signInToLocalFixture(context, baseURL);
  await page.goto(`${portHref}&region=${regionId}`);
  await expect(page.getByText("This link is invalid.")).toBeVisible();
  await page.goto(
    addressHref.replace(`region=${regionId}`, "region=RegionTwo"),
  );
  await expect(
    page.getByText("This link belongs to a different project or region."),
  ).toBeVisible();
  expect(await exactReads()).toBe(initialAddressReads);
  expect(await reads(request)).toEqual(initialPortReads);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
});

test("a scoped link does not show a foreign attachment returned by Neutron", async ({
  baseURL,
  context,
  page,
}) => {
  await signInToLocalFixture(context, baseURL);
  await page.goto(scoped(`/networking/floating-ips/${foreignFloatingIpId}`));
  await expect(
    page.getByText("This floating IP is not available in the active project."),
  ).toBeVisible();
  await expect(
    page.getByText("203.0.113.25", { exact: true }),
  ).not.toBeVisible();
  await page.goto(scoped(`/networking/ports/${foreignPortId}`));
  await expect(
    page.getByText("This port is not available in the active project."),
  ).toBeVisible();
  await expect(
    page.getByText("fixture-foreign-port", { exact: true }),
  ).not.toBeVisible();
});
