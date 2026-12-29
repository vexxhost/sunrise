import { readFile } from "node:fs/promises";
import { expect, test } from "./fixtures";
import { signInToLocalFixture } from "./support/local-session";

test("the system log supports bounded reads, mobile export, and safe refresh failures", async ({
  baseURL,
  context,
  page,
}) => {
  const instanceId = "d7cd477a-f9a2-4f3d-bd1f-84dba2d87101";
  const defaultOutput = "Boot complete\nConsole ready\n";
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto(`/compute/instances/${instanceId}/log`);

  const log = page.getByRole("region", { name: "System log output" });
  await expect(log).toHaveText(defaultOutput);
  await expect(page.getByRole("tab", { name: "System log" })).toHaveAttribute("data-state", "active");
  await page.getByRole("button", { name: "Copy system log" }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(defaultOutput);

  const downloadEvent = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download system log" }).click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toBe(`system-log-${instanceId}.txt`);
  expect(await readFile(await download.path(), "utf-8")).toBe(defaultOutput);

  await page.getByRole("button", { name: "View full log" }).click();
  await expect(page.getByRole("status")).toHaveText(
    "The log response exceeded 2 MiB. Request fewer lines.",
  );
  await expect(log).toHaveCount(0);

  const lines = page.getByRole("spinbutton", { name: "Recent lines" });
  await lines.fill("80");
  await lines.press("Enter");
  const recentOutput = `${"long-".repeat(150)}\nConsole ready\n`;
  await expect(log).toHaveText(recentOutput);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);

  const refresh = page.getByRole("button", { name: "Refresh system log" });
  await refresh.click();
  await expect(page.getByRole("status")).toHaveText(
    "Could not refresh the log. Showing the last loaded output.",
  );
  await expect(log).toHaveText(recentOutput);

  await refresh.click();
  await expect(page.getByRole("status")).toHaveText(
    "Your current role does not have permission to read the system log.",
  );
  await expect(log).toHaveCount(0);

  await refresh.click();
  await expect(page.getByRole("status")).toHaveText(
    "The cloud service could not complete this action. Try again shortly.",
  );
  await expect(log).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Copy system log" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Download system log" })).toHaveCount(0);

  await refresh.click();
  await expect(log).toHaveText("Fresh console output");
  await expect(page.getByRole("button", { name: "Copy system log" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Download system log" })).toBeVisible();
});
