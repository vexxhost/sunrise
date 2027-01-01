import type { APIRequestContext } from "@playwright/test";
import { expect, test } from "./fixtures";
import { projectId } from "./support/fake-block-storage.mjs";
import { signInToLocalFixture } from "./support/local-session";

const portPath = "/networking/ports/c6ed46d9-60c3-4fdb-bd82-6bf0b8d29";
const serverId = "d7cd477a-f9a2-4f3d-bd1f-84dba2d87103";
const focusedPortId = "c6ed46d9-60c3-4fdb-bd82-6bf0b8d29202";

function focusedInterfacePath(portId: string) {
  return `/compute/instances/${serverId}/interfaces?port=${portId}&project=${projectId}&region=RegionOne#instance-interfaces-heading`;
}

async function novaReads(request: APIRequestContext) {
  const response = await request.get(
    "http://127.0.0.1:18888/fixture-port-instance-reads",
  );
  expect(response.ok()).toBe(true);
  return response.json() as Promise<{ catalog: number; instance: number }>;
}

test("compute port focuses its exact interface on mobile and desktop without selecting it", async ({
  baseURL,
  context,
  page,
  request,
}) => {
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 390, height: 900 });
  const before = await novaReads(request);
  await page.goto(`/networking/ports/${focusedPortId}`);
  const instance = page.getByRole("link", { name: "Fixture boot provenance" });
  const href = focusedInterfacePath(focusedPortId);
  await expect(instance).toHaveAttribute("href", href);
  expect(await novaReads(request)).toEqual({
    ...before,
    instance: before.instance + 1,
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );

  await instance.press("Enter");
  await expect(page).toHaveURL(href);
  await expect(
    page.getByRole("tab", { name: "Networking", selected: true }),
  ).toBeVisible();
  const heading = page.getByRole("heading", {
    name: "Instance interfaces",
    exact: true,
  });
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();
  const table = page.getByRole("table", {
    name: "instance interfaces",
    exact: true,
  });
  const currentRow = table.getByRole("row").nth(1);
  await expect(currentRow).toHaveAttribute("aria-current", "true");
  await expect(
    currentRow.getByRole("checkbox", { name: "Select row" }),
  ).not.toBeChecked();
  await expect(
    currentRow.getByRole("link", { name: "private-b" }),
  ).toHaveAttribute("href", `/networking/ports/${focusedPortId}`);
  await expect(
    currentRow.getByRole("button", { name: "Details for private-b" }),
  ).toHaveAttribute("aria-expanded", "true");
  await expect(table.getByText("192.0.2.11", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );

  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(currentRow).toHaveAttribute("aria-current", "true");
  await expect(
    currentRow.getByRole("link", { name: focusedPortId }),
  ).toBeVisible();
  await expect(
    currentRow.getByRole("checkbox", { name: "Select row" }),
  ).not.toBeChecked();
});

test("a stale interface link never looks up an unattached port", async ({
  baseURL,
  context,
  page,
  request,
}) => {
  await signInToLocalFixture(context, baseURL);
  const stalePortId = "c6ed46d9-60c3-4fdb-bd82-6bf0b8d29401";
  const readCount = async () => {
    const response = await request.get(
      "http://127.0.0.1:18888/fixture-unattached-port-reads",
    );
    expect(response.ok()).toBe(true);
    return response.json();
  };
  const before = await readCount();
  await page.goto(focusedInterfacePath(stalePortId));
  await expect(
    page.getByText(
      "The linked interface is no longer listed on this instance.",
    ),
  ).toBeVisible();
  const table = page.getByRole("table", {
    name: "instance interfaces",
    exact: true,
  });
  await expect(table.locator("[aria-current=true]")).toHaveCount(0);
  await expect(
    table.getByRole("link", { name: focusedPortId, exact: true }),
  ).toBeVisible();
  expect(await readCount()).toBe(before);
});

test("unattached and router ports skip Nova reads until an attach picker is opened", async ({
  baseURL,
  context,
  page,
  request,
}) => {
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 390, height: 900 });
  const before = await novaReads(request);
  await page.goto(`${portPath}404`);
  await expect(
    page.getByRole("link", { name: "Router", exact: true }),
  ).toBeVisible();
  await page.goto(`${portPath}401`);
  await expect(page.getByText("Unattached", { exact: true })).toBeVisible();
  expect(await novaReads(request)).toEqual(before);
  const failure = await request.post(
    "http://127.0.0.1:18888/fixture-reject-next-instance-catalog",
    { data: {} },
  );
  expect(failure.ok()).toBe(true);
  await page
    .getByRole("button", { name: "Attach to instance", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Attach port to instance" });
  const choices = dialog.getByRole("combobox", { name: "Instance" });
  await expect(
    dialog.getByText("Could not load project instances."),
  ).toBeVisible();
  await expect(choices).toBeDisabled();
  expect(await novaReads(request)).toEqual({
    ...before,
    catalog: before.catalog + 1,
  });
  await dialog.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(choices).toBeEnabled();
  expect(await novaReads(request)).toEqual({
    ...before,
    catalog: before.catalog + 2,
  });
  await choices.click();
  await page.getByRole("option", { name: /Fixture Accepted instance/ }).click();
  await expect(
    dialog.getByRole("button", { name: "Attach port", exact: true }),
  ).toBeEnabled();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

test("an unreadable or foreign attached instance does not break the port or expose a link", async ({
  baseURL,
  context,
  page,
  request,
}) => {
  await signInToLocalFixture(context, baseURL);
  const before = await novaReads(request);
  for (const [port, name, device] of [
    [
      "402",
      "unreadable instance fixture",
      "d7cd477a-f9a2-4f3d-bd1f-84dba2d87104",
    ],
    ["403", "foreign instance fixture", "d7cd477a-f9a2-4f3d-bd1f-84dba2d87105"],
  ]) {
    await page.goto(`${portPath}${port}`);
    await expect(
      page.getByRole("heading", { name, exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Instance unavailable", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText(device, { exact: true })).toBeVisible();
    await expect(
      page.getByRole("link", { name: device, exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByText("Foreign fixture instance", { exact: true }),
    ).toHaveCount(0);
  }
  expect(await novaReads(request)).toEqual({
    ...before,
    instance: before.instance + 2,
  });
});
