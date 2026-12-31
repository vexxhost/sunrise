import { expect, test } from "./fixtures";
import { projectId } from "./support/fake-block-storage.mjs";
import { signInToLocalFixture } from "./support/local-session";

const serverId = "d7cd477a-f9a2-4f3d-bd1f-84dba2d87101";
const consolePath = `/console/${projectId}/${serverId}?protocol=vnc&region=RegionOne`;

test("console reconnect drops the old URL on failure and refuses to cross project scope", async ({
  baseURL,
  context,
  page,
}) => {
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 390, height: 900 });
  await page.routeWebSocket("**/fixture-console-socket?*", () => {});
  await page.goto(`/compute/instances/${serverId}/console`);
  await expect(
    page.getByRole("link", { name: "Open in new tab" }),
  ).toHaveAttribute("href", consolePath);
  await page.goto(consolePath);

  const raw = page.getByRole("link", { name: "Open raw" });
  await expect(raw).toHaveAttribute("href", /fixture-\d+/);
  const firstUrl = await raw.getAttribute("href");
  const reconnect = page.getByRole("button", { name: "Reconnect" });
  await expect(reconnect).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );

  await reconnect.click();
  await expect(page.getByRole("status")).toHaveText(
    "The cloud service could not complete this action. Try again shortly.",
  );
  await expect(raw).toHaveCount(0);

  await reconnect.click();
  await expect.poll(() => raw.getAttribute("href")).not.toBe(firstUrl);
  await expect(raw).toHaveAttribute("href", /fixture-\d+/);

  await signInToLocalFixture(context, baseURL, "transfer-recipient");
  await reconnect.click();
  await expect(
    page.getByRole("heading", { name: "Console unavailable" }),
  ).toBeVisible();
  await expect(
    page.getByText("This console belongs to a different project or region."),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Back to instances" }),
  ).toBeVisible();
  await expect(raw).toHaveCount(0);
  await expect(page.getByText("Fixture boot provenance")).toHaveCount(0);
});

test("a mismatched console link shows recovery without disclosing instance data", async ({
  baseURL,
  context,
  page,
}) => {
  await signInToLocalFixture(context, baseURL);
  await page.goto(consolePath.replace("RegionOne", "RegionTwo"));
  await expect(
    page.getByRole("heading", { name: "Console unavailable" }),
  ).toBeVisible();
  await expect(
    page.getByText("This console belongs to a different project or region."),
  ).toBeVisible();
  await expect(page.getByText("Fixture boot provenance")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Open raw" })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Instance diagnostics" }),
  ).toHaveCount(0);
});

test("console diagnostics open separately and stay bound to the original scope", async ({
  baseURL,
  context,
  page,
  request,
}) => {
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 390, height: 900 });
  await page.routeWebSocket("**/fixture-console-socket?*", () => {});
  await page.goto(consolePath);

  const scope = `?project=${projectId}&region=RegionOne`;
  const instancePath = `/compute/instances/${serverId}`;
  const overviewPath = `${instancePath}/overview${scope}`;
  const logPath = `${instancePath}/log${scope}`;
  await page
    .getByRole("button", { name: "Instance diagnostics" })
    .press("Enter");
  const overviewLink = page.getByRole("menuitem", {
    name: "Instance overview",
  });
  await expect(overviewLink).toHaveAttribute("href", overviewPath);
  await expect(
    page.getByRole("menuitem", { name: "System log" }),
  ).toHaveAttribute("href", logPath);
  await expect(
    page.getByRole("menuitem", { name: "Activity" }),
  ).toHaveAttribute("href", `${instancePath}/action-log${scope}`);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );

  const popup = page.waitForEvent("popup");
  await overviewLink.click();
  const instance = await popup;
  await expect(instance).toHaveURL(overviewPath);
  await expect(
    instance.getByRole("heading", { name: "Fixture boot provenance" }),
  ).toBeVisible();
  await expect(page).toHaveURL(consolePath);
  await instance.getByRole("tab", { name: "Console", exact: true }).click();
  await expect(instance).toHaveURL(`${instancePath}/console${scope}`);
  const instanceCrumb = instance.getByRole("link", {
    name: serverId,
    exact: true,
  });
  await expect(instanceCrumb).toHaveAttribute(
    "href",
    `${instancePath}${scope}`,
  );

  const instanceReads = async () => {
    const response = await request.get(
      "http://127.0.0.1:18888/fixture-console-instance-reads",
    );
    expect(response.ok()).toBe(true);
    return response.json();
  };
  const before = await instanceReads();
  await signInToLocalFixture(context, baseURL, "transfer-recipient");
  await instance.goto(logPath);
  await expect(
    instance.getByRole("heading", { name: "Instance unavailable" }),
  ).toBeVisible();
  await expect(
    instance.getByText(
      "This instance link belongs to a different project or region.",
    ),
  ).toBeVisible();
  await expect(
    instance.getByRole("link", { name: "Back to instances" }),
  ).toBeVisible();
  await expect(instance.getByText("Fixture boot provenance")).toHaveCount(0);
  await instanceCrumb.click();
  await expect(instance).toHaveURL(overviewPath);
  await expect(
    instance.getByRole("heading", { name: "Instance unavailable" }),
  ).toBeVisible();
  expect(await instanceReads()).toBe(before);
});
