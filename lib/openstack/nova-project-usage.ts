import { z } from "zod";

const dayMs = 86_400_000;
export const MAX_NOVA_USAGE_DAYS = 93;
const dateRange = z.strictObject({ from: z.iso.date(), through: z.iso.date() });
export type NovaUsageRange = z.infer<typeof dateRange>;
export type NovaUsageWindow = { start: string; end: string };
export type NovaUsageRow = {
  id: string;
  name: string | null;
  flavor: string;
  ended: boolean;
  hours: number;
  vcpuHours: number;
  memoryGiBHours: number;
  localDiskGiBHours: number;
};
export type NovaUsageReport = {
  window: NovaUsageWindow;
  rows: NovaUsageRow[];
  totals: Pick<NovaUsageRow, "hours" | "vcpuHours" | "memoryGiBHours" | "localDiskGiBHours">;
};

function utcDate(value: number) {
  return new Date(value).toISOString().slice(0, 10);
}

export function defaultNovaUsageRange(now: Date): NovaUsageRange {
  const today = Date.parse(`${utcDate(now.getTime())}T00:00:00Z`);
  return { from: utcDate(today - 7 * dayMs), through: utcDate(today - dayMs) };
}

export function parseNovaUsageRange(
  input: unknown,
  now: Date,
): NovaUsageWindow | { error: string } {
  const parsed = dateRange.safeParse(input);
  if (!parsed.success) return { error: "Enter valid UTC dates." };
  const { from, through } = parsed.data;
  const start = Date.parse(`${from}T00:00:00Z`);
  const lastDay = Date.parse(`${through}T00:00:00Z`);
  if (lastDay < start) return { error: "The end date must be on or after the start date." };
  if (lastDay > now.getTime()) return { error: "Choose an end date no later than today (UTC)." };
  if (lastDay + dayMs - start > MAX_NOVA_USAGE_DAYS * dayMs) {
    return { error: `Choose a range of at most ${MAX_NOVA_USAGE_DAYS} days.` };
  }
  const stop = Math.min(lastDay + dayMs, Math.floor(now.getTime() / 1000) * 1000);
  if (stop <= start) return { error: "The selected UTC date has just started. Try again shortly." };
  // Nova accepts UTC timestamps without an offset; reuse exactly one window on every page.
  return {
    start: new Date(start).toISOString().slice(0, 19),
    end: new Date(stop).toISOString().slice(0, 19),
  };
}
