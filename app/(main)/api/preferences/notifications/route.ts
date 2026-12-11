import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { notificationMuteRulesSchema } from "@/lib/notification-preferences";
import { preferenceIdentityFromSession } from "@/lib/preference-identity";
import { writePrefs } from "@/lib/prefs";
import { isSameOriginRequest } from "@/lib/request-origin";
import { getSession } from "@/lib/session";

const preferenceChange = z.union([
  z.object({ muted: z.boolean(), rules: z.never().optional() }),
  z.object({ muted: z.never().optional(), rules: notificationMuteRulesSchema }),
]);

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
  const parsed = preferenceChange.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid notification preference" }, { status: 400 });
  }
  const { muted, rules } = parsed.data;
  await writePrefs(rules ? { notificationMuteRules: rules } : { notificationsMuted: muted }, identity);
  return NextResponse.json(parsed.data);
}
