import type { APIRequestContext } from "@playwright/test";
import { expect, test } from "./fixtures";
import { projectId } from "./support/fake-block-storage.mjs";
import { serverGroupId, serverGroupMemberIds, serverGroupName } from "./support/fake-nova-server-groups.mjs";
import { signInToLocalFixture } from "./support/local-session";

const fixture = "http://127.0.0.1:18888/fixture-nova-server-group";
const groupPath = `/compute/server-groups/${serverGroupId}`;
const scope = `?project=${projectId}&region=RegionOne`;

async function setFixture(request: APIRequestContext, reset = false) {
  expect((await request.post(fixture, { data: { reset } })).ok()).toBe(true);
}

async function reads(request: APIRequestContext) {
  const response = await request.get(fixture);
  expect(response.ok()).toBe(true);
  return response.json() as Promise<{
    groupReads: number;
    memberReads: string[];
    instanceReads: string[];
    catalogReads: number;
  }>;
}

test("resolves only the current member page and links verified members in the original scope", async ({
  baseURL, context, page, request,
}) => {
  await setFixture(request);
  await signInToLocalFixture(context, baseURL);
  await page.setViewportSize({ width: 390, height: 900 });
  try {
    await page.goto("/compute/server-groups");
    const group = page.getByRole("link", { name: serverGroupName });
    await expect(group).toHaveAttribute("href", groupPath + scope);
    expect(await reads(request)).toMatchObject({ groupReads: 0, memberReads: [], instanceReads: [], catalogReads: 0 });
    await group.press("Enter");
    await expect(page.getByRole("heading", { name: "Members (12)", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Fixture worker 1", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Retry member details" })).toBeVisible();
    expect((await reads(request)).memberReads.sort()).toEqual(serverGroupMemberIds.slice(0, 10));
    await expect(page.getByText("Unrelated private instance")).toHaveCount(0);
    await expect(page.getByText("Instance unavailable", { exact: true })).toHaveCount(2);
    const foreign = page.getByRole("listitem").filter({ hasText: serverGroupMemberIds[1] });
    await expect(foreign.getByRole("button", { name: "Copy instance ID" })).toBeVisible();
    await expect(foreign.getByRole("link")).toHaveCount(0);

    await page.getByRole("button", { name: "Retry member details" }).press("Enter");
    await expect(page.getByRole("link", { name: "Fixture worker 4", exact: true })).toBeVisible();
    const firstPageReads = await reads(request);
    expect(firstPageReads.memberReads).toHaveLength(20);
    expect(firstPageReads.catalogReads).toBe(0);
    expect(firstPageReads.instanceReads).toEqual([]);
    await page.getByRole("button", { name: "Next member page" }).press("Enter");
    const nextMember = page.getByRole("link", { name: "Fixture worker 11", exact: true });
    const instancePath = `/compute/instances/${serverGroupMemberIds[10]}/overview${scope}`;
    await expect(nextMember).toHaveAttribute("href", instancePath);
    await expect(page.getByRole("link", { name: "Fixture worker 1", exact: true })).toHaveCount(0);
    expect((await reads(request)).memberReads.slice(20).sort()).toEqual(serverGroupMemberIds.slice(10));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await nextMember.press("Enter");
    await expect(page).toHaveURL(instancePath);
    await expect(page.getByRole("link", { name: serverGroupName })).toHaveAttribute("href", groupPath + scope);
  } finally {
    await setFixture(request, true);
  }
});

test("rejects malformed or stale placement links before requesting the group", async ({
  baseURL, context, page, request,
}) => {
  await setFixture(request);
  await signInToLocalFixture(context, baseURL);
  try {
    const before = await reads(request);
    await page.goto(groupPath + scope + "&region=RegionTwo");
    await expect(page.getByText("This link is invalid.")).toBeVisible();
    await signInToLocalFixture(context, baseURL, "transfer-recipient");
    await page.goto(groupPath + scope);
    await expect(page.getByRole("heading", { name: "Server group unavailable" })).toBeVisible();
    await expect(page.getByText("This link belongs to a different project or region.")).toBeVisible();
    expect(await reads(request)).toEqual(before);
  } finally {
    await setFixture(request, true);
  }
});
