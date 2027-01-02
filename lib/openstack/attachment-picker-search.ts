import { z } from "zod";
import { cinderResourceNameFilter } from "./cinder-resource-name";

const uuid = z.uuid().toLowerCase();

export function parseAttachmentPickerSearch(input: unknown) {
  const parsed = cinderResourceNameFilter.safeParse(input);
  if (!parsed.success) return null;
  const name = parsed.data;
  if (!name) return { kind: "browse", value: "" } as const;
  if ([...name].some((char) => char.charCodeAt(0) < 32)) return null;
  const id = uuid.safeParse(name);
  return id.success
    ? ({ kind: "id", value: id.data } as const)
    : ({ kind: "name", value: name } as const);
}
