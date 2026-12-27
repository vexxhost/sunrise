import { expect, test } from "./fixtures";
import { projectId, projectToken } from "./support/fake-block-storage.mjs";
import {
  fixtureTransferKey,
  receiveVolumeId,
} from "./support/fake-cinder-transfers.mjs";
import { signInToLocalFixture } from "./support/local-session";

const transfers = "/compute/volumes/transfers";
const requestName = "Fixture cross-project handoff";

test("a scoped recipient receives a volume only after ownership is verified", async ({
  baseURL,
  browser,
  context,
  page,
  request,
}) => {
  const donor = await browser.newContext({ baseURL });
  try {
    await signInToLocalFixture(donor, baseURL);
    const donorPage = await donor.newPage();
    await donorPage.goto(`/compute/volumes/${receiveVolumeId}`);
    await donorPage
      .getByRole("button", { name: "Create volume transfer", exact: true })
      .press("Enter");
    const create = donorPage.getByRole("dialog", {
      name: "Create volume transfer",
      exact: true,
    });
    await create
      .getByRole("textbox", { name: "Name (optional)" })
      .fill(requestName);
    await create
      .getByRole("button", { name: "Create transfer", exact: true })
      .press("Enter");
    const created = donorPage.getByRole("dialog", {
      name: "Transfer request created",
      exact: true,
    });
    const id = (
      await created.getByRole("definition").first().textContent()
    )?.trim();
    expect(id).toMatch(/^[a-f0-9-]{36}$/);
    await expect(
      created.getByText(fixtureTransferKey, { exact: true }),
    ).toBeVisible();
    await created.getByRole("button", { name: "Done" }).press("Enter");
    await donorPage.getByRole("link", { name: "View transfers" }).click();
    const donorTransfer = donorPage
      .getByRole("row")
      .filter({ hasText: requestName });
    await expect(donorTransfer).toBeVisible();

    await page.setViewportSize({ width: 390, height: 800 });
    const trigger = page.getByRole("button", {
      name: "Accept transfer",
      exact: true,
    });
    const dialog = page.getByRole("dialog", {
      name: "Accept volume transfer",
      exact: true,
    });
    const key = dialog.getByLabel("One-time key", { exact: true });
    async function submit(keyValue: string) {
      await dialog.getByRole("textbox", { name: "Transfer ID" }).fill(id!);
      await key.fill(keyValue);
      await dialog
        .getByRole("button", { name: "Accept transfer", exact: true })
        .press("Enter");
    }

    await signInToLocalFixture(context, baseURL, "transfer-reader");
    await page.goto(transfers);
    await trigger.press("Enter");
    await submit(fixtureTransferKey);
    await expect(dialog.getByRole("alert")).toContainText(
      "does not have permission",
    );
    await expect(key).toHaveValue("");

    await signInToLocalFixture(context, baseURL, "transfer-recipient");
    await page.goto(transfers);
    await expect(
      page
        .getByText("No pending volume transfers", { exact: true })
        .filter({ visible: true }),
    ).toBeVisible();
    await trigger.press("Enter");
    await expect(dialog).toContainText("Transfer recipient");
    const wrongKey = "aabbccee";
    await submit(wrongKey);
    await expect(dialog.getByRole("alert")).toContainText(
      "Check the ID and key",
    );
    await expect(dialog.getByRole("alert")).not.toContainText(wrongKey);
    await expect(key).toHaveValue("");

    await submit(fixtureTransferKey);
    const pending = page.getByRole("dialog", {
      name: "Verifying volume ownership",
      exact: true,
    });
    await expect(pending.getByRole("heading")).toBeFocused();
    await expect(
      pending.getByRole("link", { name: "View volume", exact: true }),
    ).toHaveCount(0);
    await expect(
      pending.getByLabel("One-time key", { exact: true }),
    ).toHaveCount(0);
    await pending
      .getByRole("button", { name: "Check status", exact: true })
      .press("Enter");
    const verified = page.getByRole("dialog", {
      name: "Volume received",
      exact: true,
    });
    await expect(
      verified.getByRole("link", { name: "View volume", exact: true }),
    ).toHaveAttribute("href", `/compute/volumes/${receiveVolumeId}`);
    expect(
      await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
    ).not.toContain(fixtureTransferKey);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBe(390);
    await verified
      .getByRole("link", { name: "View volume", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "Fixture transfer disk", exact: true }),
    ).toBeVisible();

    await donorPage.reload();
    await expect(donorPage.getByText(requestName, { exact: true })).toHaveCount(
      0,
    );
    const donorRead = await request.get(
      `http://127.0.0.1:18888/v3/${projectId}/volumes/${receiveVolumeId}`,
      {
        headers: { "X-Auth-Token": projectToken },
      },
    );
    expect(donorRead.status()).toBe(404);
    const donorTransferRead = await request.get(
      `http://127.0.0.1:18888/v3/${projectId}/volume-transfers/${id}`,
      {
        headers: {
          "X-Auth-Token": projectToken,
          "OpenStack-API-Version": "volume 3.59",
        },
      },
    );
    expect(donorTransferRead.status()).toBe(404);
  } finally {
    await donor.close();
  }
});
