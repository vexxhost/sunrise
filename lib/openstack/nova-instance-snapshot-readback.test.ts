import { describe, expect, it } from "vitest";
import {
  mutationErrorForStatus,
  mutationFailure,
  mutationSuccess,
} from "@/lib/mutations";
import {
  instanceSnapshotReadback,
  type InstanceSnapshotStatus,
} from "./nova-instance-snapshot";

const scope = { projectId: "project-a", regionId: "RegionOne" };
const bootSnapshot = (status: string) => ({ id: "boot-snapshot", status });

describe("instance snapshot notifications", () => {
  it.each([
    [{ imageStatus: "queued" }, false, "pending"],
    [{ imageStatus: "saving" }, false, "pending"],
    [{ imageStatus: "active" }, false, "succeeded"],
    [{ imageStatus: "active", bootSnapshot: bootSnapshot("creating") }, true, "pending"],
    [{ imageStatus: "active", bootSnapshot: bootSnapshot("available") }, true, "succeeded"],
    [{ imageStatus: "active", bootSnapshot: { issue: "Not yet visible", retryable: true } }, true, "pending"],
    [{ imageStatus: "active", bootSnapshot: { issue: "Wrong volume" } }, true, "unverified"],
    [{ imageStatus: "killed" }, false, "failed"],
    [{ imageStatus: "active", bootSnapshot: bootSnapshot("error") }, true, "failed"],
    [{ imageStatus: "active", bootSnapshot: bootSnapshot("error_deleting") }, true, "unverified"],
    [{ imageStatus: "deleted" }, false, "unverified"],
    [{ imageStatus: "deactivated" }, false, "unverified"],
  ] satisfies Array<[InstanceSnapshotStatus, boolean, string]>)(
    "settles %j (volume backed: %s) as %s",
    (data, volumeBacked, expected) => {
      expect(instanceSnapshotReadback(mutationSuccess({
        data, scope, message: "Snapshot status loaded.",
      }), volumeBacked)).toMatchObject({ ok: true, data: expected });
    },
  );

  it("retries a newly accepted image that is not visible yet, but does not retry a policy denial", () => {
    for (const [status, retryable] of [[404, true], [403, false]] as const) {
      const read = mutationFailure(mutationErrorForStatus(status, "read the image"), scope);
      expect(instanceSnapshotReadback(read, false)).toMatchObject({
        ok: false,
        error: { status, retryable },
      });
    }
  });
});
