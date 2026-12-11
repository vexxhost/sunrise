import { NextRequest, NextResponse } from "next/server";
import { preferenceIdentityFromSession } from "@/lib/preference-identity";
import { writePrefs } from "@/lib/prefs";
import { isSameOriginRequest } from "@/lib/request-origin";
import { getSession } from "@/lib/session";

export async function POST(request: NextRequest) {
  if (
    !request.headers.get("origin") ||
    !isSameOriginRequest(request.headers, request.nextUrl.origin)
  ) {
    return NextResponse.json({ error: "Invalid request origin" }, { status: 403 });
  }

  const session = await getSession();
  const identity = preferenceIdentityFromSession(session);
  if (!session.keystoneProjectToken || !identity) {
    return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  const muted = body && typeof body === "object" && "muted" in body
    ? body.muted
    : undefined;
  if (typeof muted !== "boolean") {
    return NextResponse.json({ error: "Mute state must be a boolean" }, { status: 400 });
  }

  await writePrefs({ notificationsMuted: muted }, identity);
  return NextResponse.json({ muted });
}
