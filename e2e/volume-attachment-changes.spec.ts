import { expect, test } from "./fixtures";
import { signInToLocalFixture } from "./support/local-session";

const fixture = "http://127.0.0.1:18888/fixture-boot-volume-attachment";
const serverId = "d7cd477a-f9a2-4f3d-bd1f-84dba2d87103";
const volumeId = "757ca61a-0294-44db-935c-f969709f3802";

test("reviews the exact attachment before detaching or changing its deletion policy", async ({
  baseURL,
  context,
  page,
  request,
}) => {
  const changeFixture = async (data: Record<string, boolean>) => {
    expect((await request.post(fixture, { data })).ok()).toBe(true);
  };
  const writes = async () => {
    const response = await request.get(fixture);
    expect(response.ok()).toBe(true);
    return (await response.json()).writes;
  };
  await changeFixture({ reset: true });
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 390, height: 900 });
  try {
    await page.goto(`/compute/volumes/${volumeId}`);
    await page
      .getByRole("button", { name: "Detach volume", exact: true })
      .click();
    const cinderDialog = page.getByRole("dialog", { name: "Detach volume" });
    await expect(
      cinderDialog.getByRole("combobox", { name: "Attachment" }),
    ).toContainText("/dev/vdb");
    await changeFixture({ replace: true });
    await cinderDialog
      .getByRole("button", { name: "Detach", exact: true })
      .click();
    await expect(
      cinderDialog.getByText(/The attachment changed/),
    ).toBeVisible();
    await expect(
      cinderDialog.getByRole("button", { name: "Detach", exact: true }),
    ).toBeDisabled();
    expect(await writes()).toEqual([]);

    await page.goto(`/compute/instances/${serverId}/overview`);
    const policy = page.getByRole("checkbox", {
      name: "Delete with instance: Fixture data disk",
    });
    await expect(policy).toBeEnabled();
    await expect(policy).not.toBeChecked();
    await changeFixture({ deleteWithInstance: true });
    await policy.press("Space");
    await expect(
      page.getByText(/The delete-with-instance setting changed/),
    ).toBeVisible();
    await expect(policy).toBeChecked();
    expect(await writes()).toEqual([]);

    await policy.press("Space");
    await expect(policy).not.toBeChecked();
    const detach = page.getByRole("button", {
      name: "Detach Fixture data disk",
      exact: true,
    });
    await detach.press("Enter");
    const novaDialog = page.getByRole("dialog", { name: "Detach volume?" });
    await expect(
      novaDialog.getByText("Reported device: /dev/vdb"),
    ).toBeVisible();
    await novaDialog
      .getByRole("button", { name: "Detach volume", exact: true })
      .click();
    await expect(novaDialog).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "Fixture data disk" }),
    ).toHaveCount(0);
    expect(await writes()).toEqual([
      {
        method: "PUT",
        version: "compute 2.85",
        body: { volumeAttachment: { volumeId, delete_on_termination: false } },
      },
      { method: "DELETE", version: "compute 2.79" },
    ]);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(390);
  } finally {
    await changeFixture({ reset: true });
  }
});
