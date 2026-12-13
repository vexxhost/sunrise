import type { ZodType } from "zod";
import { mutationFailure, type MutationFailure, type MutationScope } from "./mutations";

type ParsedInput<T> = { ok: true; value: T } | { ok: false; result: MutationFailure };

export function validationFailure(scope: MutationScope, message: string): MutationFailure {
  return mutationFailure({ code: "validation-failed", message, retryable: false }, scope);
}

export function parseInput<T>(schema: ZodType<T>, value: unknown, scope: MutationScope): ParsedInput<T> {
  const parsed = schema.safeParse(value);
  if (parsed.success) return { ok: true, value: parsed.data };

  const message = parsed.error.issues[0]?.message ?? "Review the values and try again.";
  return { ok: false, result: validationFailure(scope, message) };
}
