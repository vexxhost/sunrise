import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

const cursorPattern = /^([0-9a-f-]{36})\.([A-Za-z0-9_-]{43})$/;
const uuid = z.uuid();

export function parseCinderPageCursor(cursor: unknown) {
  const parts =
    typeof cursor === "string" && cursor.length === 80
      ? cursorPattern.exec(cursor)
      : null;
  if (!parts || !uuid.safeParse(parts[1]).success) return null;
  return { marker: parts[1], signature: parts[2] };
}

function signature(context: readonly string[], marker: string) {
  const secret = process.env.SUNRISE_SESSION_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error(
      "Missing session configuration for Block Storage pagination.",
    );
  }
  return createHmac("sha256", secret)
    .update(JSON.stringify([...context, marker]))
    .digest("base64url");
}

export function createCinderPageCursor(
  context: readonly string[],
  marker: string,
) {
  return `${marker}.${signature(context, marker)}`;
}

export function verifyCinderPageCursor(
  context: readonly string[],
  cursor: NonNullable<ReturnType<typeof parseCinderPageCursor>>,
) {
  return timingSafeEqual(
    Buffer.from(cursor.signature),
    Buffer.from(signature(context, cursor.marker)),
  );
}
