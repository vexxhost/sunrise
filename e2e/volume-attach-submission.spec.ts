import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import {
  candidateAttachmentServerId,
  candidateAttachmentVolumeId,
  candidateAttachmentVolumeName,
} from "./support/fake-boot-images.mjs";
import { signInToLocalFixture } from "./support/local-session";

const fixture = "http://127.0.0.1:18888/fixture-new-volume-attach";
const instancePath = `/compute/instances/${candidateAttachmentServerId}/overview`;

async function setFixture(
  request: APIRequestContext,
  data: Record<string, boolean | string>,
) {
  expect((await request.post(fixture, { data })).ok()).toBe(true);
}

async function writes(request: APIRequestContext) {
  const response = await request.get(fixture);
  expect(response.ok()).toBe(true);
  return (await response.json()).writes;
}

async function openInstanceAttach(page: Page) {
  await page.goto(instancePath);
  await page
    .getByRole("button", { name: "Instance actions", exact: true })
    .press("Enter");
  await page
    .getByRole("menuitem", { name: "Attach volume", exact: true })
    .press("Enter");
  const dialog = page.getByRole("dialog", {
    name: "Attach volume",
    exact: true,
  });
  await dialog.getByRole("combobox", { name: "Volume", exact: true }).click();
  await page
    .getByRole("option", { name: new RegExp(candidateAttachmentVolumeName) })
    .click();
  return dialog;
}

async function openVolumeAttach(page: Page) {
  await page.goto(`/compute/volumes/${candidateAttachmentVolumeId}`);
  await page
    .getByRole("button", { name: "Attach volume", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Attach volume",
    exact: true,
  });
  await dialog.getByRole("combobox", { name: "Instance", exact: true }).click();
  await page.getByRole("option", { name: /Fixture boot provenance/ }).click();
  return dialog;
}

test("the Volumes picker refuses an instance locked after selection", async ({
  baseURL,
  context,
  page,
  request,
}) => {
  await setFixture(request, {});
  await signInToLocalFixture(context, baseURL);
  try {
    const dialog = await openVolumeAttach(page);
    await setFixture(request, { locked: true });
    const submit = dialog.getByRole("button", { name: "Attach", exact: true });
    await submit.click();
    await expect(
      dialog.getByText(/This instance is locked or busy/),
    ).toBeVisible();
    await expect(submit).toBeDisabled();
    expect(await writes(request)).toEqual([]);
  } finally {
    await setFixture(request, { reset: true });
  }
});

test("the Instances picker rejects a stale volume and does not retry an uncertain submission", async ({
  baseURL,
  context,
  page,
  request,
}) => {
  await setFixture(request, {});
  await signInToLocalFixture(context, baseURL);
  try {
    let dialog = await openInstanceAttach(page);
    await setFixture(request, { volumeStatus: "maintenance" });
    let submit = dialog.getByRole("button", {
      name: "Attach volume",
      exact: true,
    });
    await submit.click();
    await expect(
      dialog.getByText(/This volume is no longer available/),
    ).toBeVisible();
    expect(await writes(request)).toEqual([]);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();

    await setFixture(request, { volumeStatus: "available", rejectReply: true });
    dialog = await openInstanceAttach(page);
    submit = dialog.getByRole("button", { name: "Attach volume", exact: true });
    await submit.click();
    await expect(
      dialog.getByText(/Attachment could not be confirmed/),
    ).toBeVisible();
    await expect(submit).toBeDisabled();
    await dialog
      .getByRole("button", { name: "Close", exact: true })
      .last()
      .click();
    expect(await writes(request)).toHaveLength(1);
    await expect(
      page.getByRole("link", { name: candidateAttachmentVolumeName }),
    ).toHaveCount(0);
  } finally {
    await setFixture(request, { reset: true });
  }
});

test("an accepted attach appears in storage only after the backend reports it", async ({
  baseURL,
  context,
  page,
  request,
}) => {
  await setFixture(request, {});
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 390, height: 900 });
  try {
    const dialog = await openInstanceAttach(page);
    await dialog
      .getByRole("button", { name: "Attach volume", exact: true })
      .press("Enter");
    await expect(dialog).toHaveCount(0);
    expect(await writes(request)).toEqual([
      {
        version: "compute 2.79",
        body: {
          volumeAttachment: {
            volumeId: candidateAttachmentVolumeId,
            delete_on_termination: false,
          },
        },
      },
    ]);
    const volume = page.getByRole("link", {
      name: candidateAttachmentVolumeName,
    });
    await expect(volume).toHaveCount(0);
    await setFixture(request, { confirmed: true });
    await expect(volume).toBeVisible({ timeout: 15_000 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(390);
  } finally {
    await setFixture(request, { reset: true });
  }
});

test("the open volume details update when the attachment finishes", async ({
  baseURL,
  context,
  page,
  request,
}) => {
  await setFixture(request, {});
  await signInToLocalFixture(context, baseURL);
  try {
    const dialog = await openVolumeAttach(page);
    await dialog.getByRole("button", { name: "Attach", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText("Not attached", { exact: true })).toBeVisible();
    await setFixture(request, { confirmed: true });
    await expect(
      page.getByRole("link", { name: candidateAttachmentServerId }),
    ).toBeVisible({ timeout: 15_000 });
    expect(await writes(request)).toHaveLength(1);
  } finally {
    await setFixture(request, { reset: true });
  }
});

for (const { view, open, submitLabel, attachedLabel } of [
  {
    view: "Instances",
    open: openInstanceAttach,
    submitLabel: "Attach volume",
    attachedLabel: candidateAttachmentVolumeName,
  },
  {
    view: "Volumes",
    open: openVolumeAttach,
    submitLabel: "Attach",
    attachedLabel: candidateAttachmentServerId,
  },
]) {
  test(`${view} refreshes attachments after Nova completes the write but returns an error`, async ({
    baseURL,
    context,
    page,
    request,
  }) => {
    await setFixture(request, { rejectReply: true, completeBeforeReply: true });
    await signInToLocalFixture(context, baseURL);
    try {
      await page.setViewportSize({ width: 390, height: 900 });
      const dialog = await open(page);
      const submit = dialog.getByRole("button", {
        name: submitLabel,
        exact: true,
      });
      await submit.click();
      await expect(
        dialog.getByText(/Attachment could not be confirmed/),
      ).toBeVisible();
      await expect(submit).toBeDisabled();
      await dialog
        .getByRole("button", { name: "Close", exact: true })
        .last()
        .click();
      await expect(dialog).toHaveCount(0);
      await expect(
        page.getByRole("link", { name: attachedLabel, exact: true }),
      ).toBeVisible();
      expect(await writes(request)).toHaveLength(1);
    } finally {
      await setFixture(request, { reset: true });
    }
  });
}
