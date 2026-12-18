import { describe, expect, it } from "vitest";
import { messagePaginationScope } from "./message-pagination-scope";

const scope = (query: string, regionId = "RegionOne", projectId = "project-a") =>
  messagePaginationScope(regionId, projectId, new URLSearchParams(query));

describe("Cinder message pagination scope", () => {
  it("keeps the same view key across a list and its exact message detail", () => {
    const query = "q=REQ-21FDA59B-7770-4B9D-9E44-34DDBD2003A3&type=VOLUME_BACKUP";
    expect(scope(query)).toBe(scope(
      "id=example&type=VOLUME_BACKUP&q=req-21fda59b-7770-4b9d-9e44-34ddbd2003a3",
    ));
    expect(scope("id=example")).toBe(scope("q=&type=all"));
  });

  it("isolates filters, invalid input, project, and region", () => {
    const unfiltered = scope("");
    for (const other of [
      scope("q=2de94315-4fb9-4c3b-ba79-a397035fe142"),
      scope("type=VOLUME_BACKUP"),
      scope("q=invalid"),
      scope("type=all&type=VOLUME_BACKUP"),
      scope("q=&q="),
      scope("", "RegionTwo"),
      scope("", "RegionOne", "project-b"),
    ]) {
      expect(other).not.toBe(unfiltered);
    }
  });
});
