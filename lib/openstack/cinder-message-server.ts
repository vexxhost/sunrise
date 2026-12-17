import "server-only";

import { unstable_rethrow } from "next/navigation";
import { getServicePolicy } from "@/lib/deployment-config";
import { isServiceEnabled } from "@/lib/service-policy";
import { getSession } from "@/lib/session";
import { parseCinderMessageId } from "./cinder-message-filter";
import {
  CINDER_MESSAGES_API_VERSION,
  cinderMessagesPath,
  parseCinderMessagePage,
} from "./cinder-messages";
import { OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

export async function readCinderMessage(value: unknown) {
  const id = parseCinderMessageId(value);
  if (!id) return { status: "invalid" } as const;
  const { projectId, regionId, keystoneProjectToken } = await getSession();
  if (!projectId || !regionId || !keystoneProjectToken)
    return { status: "unavailable" } as const;
  if (!isServiceEnabled(getServicePolicy(), "volume", regionId))
    return { status: "unavailable" } as const;

  try {
    // The single-message endpoint doesn't accept a project filter. Use the
    // collection with both filters so a project admin has the same scope.
    const { messages } = parseCinderMessagePage(
      await openstackRequest({
        regionId,
        serviceType: "volumev3",
        serviceName: "cinder",
        apiVersion: CINDER_MESSAGES_API_VERSION,
        path: cinderMessagesPath(projectId, 2, { id }),
        errorMode: "throw",
      }),
      projectId,
      2,
    );
    if (!messages.length) return { status: "missing" } as const;
    if (messages.length !== 1 || parseCinderMessageId(messages[0].id) !== id)
      return { status: "unavailable" } as const;
    return { status: "available", message: messages[0] } as const;
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof OpenStackRequestError && error.status === 403)
      return { status: "forbidden" } as const;
    return { status: "unavailable" } as const;
  }
}
