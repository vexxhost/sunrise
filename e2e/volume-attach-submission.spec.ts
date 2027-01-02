import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import {
  candidateAttachmentServerId,
  candidateAttachmentVolumeId,
  candidateAttachmentVolumeName,
} from "./support/fake-boot-images.mjs";
import { projectId } from "./support/fake-block-storage.mjs";
import { signInToLocalFixture } from "./support/local-session";

const fixture = "http://127.0.0.1:18888/fixture-new-volume-attach";
const instancePath = `/compute/instances/${candidateAttachmentServerId}/overview`;
const volumePath = `/compute/volumes/${candidateAttachmentVolumeId}`;

async function setFixture(
  request: APIRequestContext,
  data: Record<string, boolean | string>,
) {
  expect((await request.post(fixture, { data })).ok()).toBe(true);
}

async function fixtureState(request: APIRequestContext) {
  const response = await request.get(fixture);
  expect(response.ok()).toBe(true);
  return response.json();
}

async function writes(request: APIRequestContext) {
  return (await fixtureState(request)).writes;
}

async function showInstanceAttach(page: Page) {
  await page
    .getByRole("button", { name: "Instance actions", exact: true })
    .press("Enter");
  await page
    .getByRole("menuitem", { name: "Attach volume", exact: true })
    .press("Enter");
  return page.getByRole("dialog", { name: "Attach volume", exact: true });
}

async function openInstanceAttach(page: Page) {
  await page.goto(instancePath);
  const dialog = await showInstanceAttach(page);
  await dialog.getByRole("combobox", { name: "Volume", exact: true }).click();
  await page
    .getByRole("option", { name: new RegExp(candidateAttachmentVolumeName) })
    .click();
  return dialog;
}

async function showVolumeAttach(page: Page) {
  await page
    .getByRole("button", { name: "Attach volume", exact: true })
    .click();
  return page.getByRole("dialog", { name: "Attach volume", exact: true });
}

async function openVolumeAttach(page: Page) {
  await page.goto(volumePath);
  const dialog = await showVolumeAttach(page);
  await dialog.getByRole("combobox", { name: "Instance", exact: true }).click();
  await page.getByRole("option", { name: /Fixture boot provenance/ }).click();
  return dialog;
}

for (const { kind, label, path, show, option, targetId, submitLabel, limit } of [
  {
    kind: "volume",
    label: "Volume",
    path: instancePath,
    show: showInstanceAttach,
    option: candidateAttachmentVolumeName,
    targetId: candidateAttachmentVolumeId,
    submitLabel: "Attach volume",
    limit: "21",
  },
  {
    kind: "instance",
    label: "Instance",
    path: volumePath,
    show: showVolumeAttach,
    option: "Fixture boot provenance",
    targetId: candidateAttachmentServerId,
    submitLabel: "Attach",
    limit: "50",
  },
] as const) {
  test(`the ${kind} picker can page past ineligible rows, retry, and retain its selection`, async ({
    baseURL,
    context,
    page,
    request,
  }) => {
    await setFixture(request, { paged: true, failNextPage: true });
    await signInToLocalFixture(context, baseURL);
    await page.setViewportSize({ width: 390, height: 900 });
    try {
      await page.goto(path);
      expect((await fixtureState(request)).catalogReads[kind]).toEqual([]);
      const dialog = await show(page);
      const picker = dialog.getByRole("combobox", { name: label, exact: true });
      await expect(
        dialog.getByText(`No eligible ${kind}s on this page.`),
      ).toBeVisible();
      await expect(picker).toBeDisabled();
      const firstReads = (await fixtureState(request)).catalogReads[kind];
      expect(firstReads).toEqual([{ marker: null, limit }]);
      await dialog
        .getByRole("button", { name: `Next ${kind} page` })
        .press("Enter");
      await expect(dialog.getByText(`Could not load ${kind}s.`)).toBeVisible();
      await expect(picker).toBeDisabled();
      await dialog
        .getByRole("button", { name: `Retry ${kind} list` })
        .press("Enter");
      await picker.click();
      await page.getByRole("option", { name: new RegExp(option) }).click();
      await dialog
        .getByRole("button", { name: `Previous ${kind} page` })
        .press("Enter");
      await expect(
        dialog.getByText(`No eligible ${kind}s on this page.`),
      ).toBeVisible();
      await expect(picker).toContainText(option);
      await expect(
        dialog.getByRole("button", { name: submitLabel, exact: true }),
      ).toBeEnabled();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBe(390);
      const [{ marker: first }, { marker: failed }, { marker: retried }] = (
        await fixtureState(request)
      ).catalogReads[kind];
      expect(first).toBeNull();
      expect(failed).toMatch(/^[0-9a-f-]{36}$/);
      expect(retried).toBe(failed);
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(dialog).toHaveCount(0);
      expect(await writes(request)).toEqual([]);
    } finally {
      await setFixture(request, { reset: true });
    }
  });

  test(`the ${kind} picker finds an exact name and ID without paging`, async ({
    baseURL, context, page, request,
  }) => {
    await setFixture(request, { paged: true });
    await signInToLocalFixture(context, baseURL);
    await page.setViewportSize({ width: 390, height: 900 });
    try {
      await page.goto(path);
      const dialog = await show(page);
      const picker = dialog.getByRole("combobox", { name: label, exact: true });
      const input = dialog.getByRole("textbox", { name: label + " name or ID" });
      await expect(dialog.getByText(`No eligible ${kind}s on this page.`)).toBeVisible();
      await input.fill(option);
      const initial = await fixtureState(request);
      expect(initial.catalogReads[kind]).toEqual([{ marker: null, limit }]);
      await input.press("Enter");
      await picker.click();
      await page.getByRole("option", { name: new RegExp(option) }).click();
      const filtered = await fixtureState(request);
      expect(filtered.catalogReads[kind].slice(1)).toEqual([
        { marker: null, limit, name: kind === "volume" ? option : "^" + option + "$" },
      ]);

      await input.fill(targetId.toUpperCase());
      await dialog.getByRole("button", { name: `Search ${kind}s` }).click();
      await expect.poll(async () => (await fixtureState(request)).exactReads[kind])
        .toBe(filtered.exactReads[kind] + 1);
      await expect(picker).toBeEnabled();
      expect((await fixtureState(request)).catalogReads[kind]).toEqual(filtered.catalogReads[kind]);
      await expect(picker).toContainText(option);
      await input.fill("no such attachment target");
      await input.press("Enter");
      await expect(dialog.getByText(`No eligible ${kind}s match this search.`)).toBeVisible();
      await expect(picker).toContainText(option);
      await dialog.getByRole("button", { name: `Clear ${kind} search` }).click();
      await expect(input).toHaveValue("");
      await expect(dialog.getByText(`No eligible ${kind}s on this page.`)).toBeVisible();
      await expect(picker).toContainText(option);
      const submit = dialog.getByRole("button", { name: submitLabel, exact: true });
      await expect(submit).toBeEnabled();

      await setFixture(request, { targetMissing: true });
      await input.fill(targetId);
      await input.press("Enter");
      await expect(dialog.getByText(`The selected ${kind} is no longer available for this attachment.`)).toBeVisible();
      await expect(submit).toBeDisabled();
      await dialog.getByRole("button", { name: `Clear ${kind} search` }).click();
      await expect(dialog.getByText(`No eligible ${kind}s on this page.`)).toBeVisible();
      await expect(picker).not.toContainText(option);
      await expect(submit).toBeDisabled();
      expect(await writes(request)).toEqual([]);
    } finally {
      await setFixture(request, { reset: true });
    }
  });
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
    const attachments = page.getByRole("link", { name: "View attachments", exact: true });
    const attachmentHref = `${volumePath}?instance=${candidateAttachmentServerId}&project=${projectId}&region=RegionOne#volume-attachments-heading`;
    await expect(attachments).toHaveAttribute("href", attachmentHref);
    await attachments.press("Enter");
    await expect(page).toHaveURL(attachmentHref);
    await expect(page.getByRole("heading", { name: "Attachments", exact: true })).toBeFocused();
    await expect(page.getByText("Selected instance", { exact: true })).toBeVisible();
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
