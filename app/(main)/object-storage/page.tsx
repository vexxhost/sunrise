import { Database, KeyRound, ShieldCheck, UserRoundCheck } from "lucide-react";
import { ObjectStorageAuthRedirect } from "@/components/Auth/ObjectStorageAuthRedirect";
import { CreateResourceMenu } from "@/components/resources/CreateResourceMenu";
import {
  ServiceLandingPage,
  ServiceAvailabilityPage,
  ServiceLandingSection,
  ServiceRecentResources,
  ServiceResourceGrid,
  type ServiceLandingMetric,
} from "@/components/service-landing/ServiceLanding";
import { loadCloudContext } from "@/lib/cloud-context";
import { createActionsForService } from "@/lib/create-actions";
import { listBucketsForRender } from "@/lib/s3/actions";
import { summarizeS3Inventory } from "@/lib/s3/inventory-summary";
import { listRolesForRender } from "@/lib/s3/role-actions";
import { RoleDetailsDialog } from "./RoleDetailsDialog";

export const dynamic = "force-dynamic";

const unavailableCountDetail = {
  Denied: "Listing denied for the current session",
  Unavailable: "Could not read the complete list",
};

export default async function ObjectStoragePage() {
  const cloud = await loadCloudContext();
  const { snapshot } = cloud;

  if (snapshot.objectStorage.backend !== "s3") {
    return (
      <ServiceAvailabilityPage
        title="Object Storage"
        description="Store and retrieve unstructured data through the backend selected for this region."
        context={snapshot}
        serviceId="object-storage"
        resourceLabel={
          snapshot.objectStorage.backend === "swift"
            ? "Swift Object Storage"
            : "Object Storage"
        }
      />
    );
  }

  const [bucketResult, roleResult] = await Promise.all([
    listBucketsForRender(),
    listRolesForRender(),
  ]);
  const resources = [
    ...snapshot.personalResources.pinned,
    ...snapshot.personalResources.recent,
  ];

  if (
    (!bucketResult.ok && bucketResult.needsAuth) ||
    (!roleResult.ok && roleResult.needsAuth)
  ) {
    return <ObjectStorageAuthRedirect />;
  }

  const buckets = summarizeS3Inventory(bucketResult, "buckets");
  const roles = summarizeS3Inventory(roleResult, "roles");
  const metrics: ServiceLandingMetric[] = [
    {
      icon: Database,
      label: "Buckets",
      value: String(buckets.count ?? "-"),
      detail:
        buckets.listing === "Allowed"
          ? "Buckets visible in the active RGW account"
          : unavailableCountDetail[buckets.listing],
    },
    {
      icon: ShieldCheck,
      label: "Access roles",
      value: String(roles.count ?? "-"),
      detail:
        roles.listing === "Allowed"
          ? "IAM roles visible to the current session"
          : unavailableCountDetail[roles.listing],
    },
    {
      icon: UserRoundCheck,
      label: "Bucket listing",
      value: buckets.listing,
      detail: "S3 inventory access for the active project",
    },
    {
      icon: KeyRound,
      label: "Role listing",
      value: roles.listing,
      detail: "IAM inventory access for the active project",
    },
  ];
  const createActions = createActionsForService(
    snapshot.createActions,
    "object-storage",
  );
  const createById = new Map(
    createActions.map((action) => [action.id, action]),
  );

  return (
    <ServiceLandingPage
      title="Object Storage"
      description="Browse S3-compatible buckets and objects, and inspect the RGW role used by the active project."
      context={snapshot}
      serviceId="object-storage"
      actions={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <CreateResourceMenu actions={createActions} />
          <RoleDetailsDialog />
        </div>
      }
      metrics={metrics}
    >
      <ServiceLandingSection
        title="Quick access"
        description="Open storage resources available through the current RGW credentials."
      >
        <ServiceResourceGrid
          resources={[
            {
              name: "Buckets",
              href: "/object-storage/buckets",
              icon: Database,
              description:
                "Browse buckets and manage objects through server or direct browser mode.",
              meta:
                buckets.count === null
                  ? "Count unavailable"
                  : `${buckets.count} visible`,
              badge:
                buckets.listing === "Allowed" ? undefined : buckets.listing,
              createAction: createById.get("bucket"),
            },
            {
              name: "Access roles",
              href: "/object-storage/roles",
              icon: ShieldCheck,
              description:
                "Inspect IAM roles, trust policies, and permissions in the active RGW account.",
              meta:
                roles.count === null
                  ? "Count unavailable"
                  : `${roles.count} visible`,
              badge: roles.listing === "Allowed" ? undefined : roles.listing,
              createAction: createById.get("role"),
            },
          ]}
        />
      </ServiceLandingSection>

      <ServiceRecentResources
        resources={resources}
        kinds={["bucket"]}
        emptyMessage="No pinned or recently viewed buckets in this project."
      />
    </ServiceLandingPage>
  );
}
