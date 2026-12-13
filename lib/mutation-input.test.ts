import { describe, expect, it } from "vitest";
import { z } from "zod";
import { parseInput, validationFailure } from "./mutation-input";

const scope = { projectId: "project-a", regionId: "RegionOne" };

describe("mutation input", () => {
  it("returns the schema output, including coercion, normalization, and defaults", () => {
    const schema = z.object({
      name: z.string().trim().toLowerCase(),
      count: z.coerce.number().int(),
      mode: z.literal("automatic").default("automatic"),
    });
    expect(parseInput(schema, { name: "  Worker  ", count: "3", ignored: true }, scope))
      .toEqual({ ok: true, value: { name: "worker", count: 3, mode: "automatic" } });
  });

  it("returns the first schema issue without exposing the raw input or Zod state", () => {
    const schema = z.object({
      name: z.string().min(2, "Enter a longer name."),
      replicas: z.int().positive("Enter a positive replica count."),
    });
    expect(parseInput(schema, { name: "n", replicas: -1 }, scope)).toEqual({
      ok: false,
      result: {
        ok: false, status: "error", scope,
        error: { code: "validation-failed", message: "Enter a longer name.", retryable: false },
      },
    });
  });

  it("keeps explicit service-specific validation failures scoped and non-retryable", () => {
    expect(validationFailure({ projectId: "project-b" }, "Choose a detached volume.")).toEqual({
      ok: false, status: "error", scope: { projectId: "project-b" },
      error: { code: "validation-failed", message: "Choose a detached volume.", retryable: false },
    });
  });
});
