export const MAX_ZONE_IMPORT_BYTES = 256 * 1024;
export const zoneImportSizeError = "Use a zone file no larger than 256 KiB.";

export function canRemoveZoneImport(status: string) {
  return status === "COMPLETE" || status === "ERROR";
}

export function zoneImportInputError(value: string) {
  if (!value.trim()) return "Enter a DNS zone file.";
  if (
    value.length > MAX_ZONE_IMPORT_BYTES ||
    new TextEncoder().encode(value).length > MAX_ZONE_IMPORT_BYTES
  )
    return zoneImportSizeError;
  if (value.includes("\0")) return "Use a UTF-8 text zone file.";
  if (/^[ \t]*\$(?:INCLUDE|GENERATE)(?:[ \t;]|$)/im.test(value))
    return "Use a self-contained zone file with explicit records. $INCLUDE and $GENERATE are not supported.";
  return undefined;
}
