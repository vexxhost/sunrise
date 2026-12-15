import "server-only";

import { createHash } from "node:crypto";
import { cache } from "react";
import { takeCloudContextBootstrap } from "@/lib/cloud-context-bootstrap";
import {
  buildCloudContextSnapshot,
  type CloudContextSnapshot,
} from "@/lib/cloud-context-snapshot";
import { getProjects, getRegions } from "@/lib/keystone/queries";
import {
  getServiceCatalog,
  type OpenStackCatalogService,
} from "@/lib/openstack/catalog";
import { getUserInfo } from "@/lib/openstack/keystone-actions";
import { readPrefs } from "@/lib/prefs";
import { preferenceIdentityFromSession } from "@/lib/preference-identity";
import { getSession } from "@/lib/session";
import type { SunriseAppearance } from "@/lib/theme-preference";
import {
  getOperatorAdvisoryPolicy,
  getServicePolicy,
} from "@/lib/deployment-config";
import { enabledOperatorAdvisoryGroups } from "@/lib/operator-advisory-policy";

export type CloudContext = {
  keystoneToken?: string;
  catalog: OpenStackCatalogService[] | null;
  appearance: SunriseAppearance;
  operationHistorySessionKey?: string;
  snapshot: CloudContextSnapshot;
};

export async function loadCloudContextUncached(): Promise<CloudContext> {
  const session = await getSession();
  const servicePolicy = getServicePolicy();
  const bootstrap = takeCloudContextBootstrap(session.cloudContextBootstrapId);
  const knownUserName =
    bootstrap?.userName ??
    session.oidcIdentity?.preferredUsername ??
    session.oidcIdentity?.displayName;
  const preferenceIdentity = preferenceIdentityFromSession(session);
  const [prefs, projects, regions, userInfo, catalog] = await Promise.all([
    readPrefs(preferenceIdentity),
    bootstrap
      ? Promise.resolve(
          [...bootstrap.projects].sort((a, b) => a.name.localeCompare(b.name)),
        )
      : getProjects(),
    bootstrap
      ? Promise.resolve(
          [...bootstrap.regions].sort((a, b) => a.id.localeCompare(b.id)),
        )
      : getRegions(),
    knownUserName ? Promise.resolve(null) : getUserInfo(),
    bootstrap?.catalog
      ? Promise.resolve(bootstrap.catalog)
      : session.keystoneProjectToken
        ? getServiceCatalog(session.keystoneProjectToken)
        : Promise.resolve(null),
  ]);

  return {
    keystoneToken: session.keystoneProjectToken,
    catalog,
    appearance: prefs.appearance ?? "system",
    operationHistorySessionKey: session.keystoneProjectToken && session.sessionId
      ? createHash("sha256").update("sunrise:operation-history\0").update(session.sessionId).digest("base64url")
      : undefined,
    snapshot: buildCloudContextSnapshot({
      session,
      prefs,
      projects,
      regions,
      userName: knownUserName ?? userInfo?.name,
      catalog,
      servicePolicy,
      operatorAdvisoryGroups: enabledOperatorAdvisoryGroups(
        getOperatorAdvisoryPolicy(),
        session.regionId,
      ),
    }),
  };
}

export const loadCloudContext = cache(loadCloudContextUncached);
