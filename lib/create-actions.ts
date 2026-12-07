import {
  resolveServiceEndpoint,
  type OpenStackCatalogService,
} from "@/lib/openstack/catalog";
import { resolveObjectStorageBackend } from "@/lib/object-storage/backend";
import type { MutationCapability } from "@/lib/mutations";
import {
  defaultServicePolicy,
  enabledObjectStorageBackends,
  isServiceEnabled,
  type OpenStackServiceId,
  type ObjectStorageBackend,
  type ServicePolicy,
} from "@/lib/service-policy";

export type CreateActionId =
  | "instance"
  | "image"
  | "volume"
  | "snapshot"
  | "network"
  | "router"
  | "port"
  | "floating-ip"
  | "security-group"
  | "address-group"
  | "load-balancer"
  | "key-pair"
  | "cluster"
  | "cluster-template"
  | "bucket"
  | "role"
  | "application-credential"
  | "share"
  | "share-network"
  | "share-snapshot"
  | "security-service"
  | "secret"
  | "secret-container"
  | "secret-order";

export type CreateActionService =
  | "compute"
  | "networking"
  | "kubernetes"
  | "object-storage"
  | "identity"
  | "shared-file-system"
  | "key-manager";

export type CreateAction = {
  id: CreateActionId;
  label: string;
  description: string;
  href: string;
  service: CreateActionService;
  group: string;
  capability: MutationCapability;
};

type CatalogIdentity = {
  serviceType: string;
  serviceName: string;
};

type CreateActionDefinition = Omit<CreateAction, "capability"> & {
  policyService: OpenStackServiceId;
  catalogIdentities: CatalogIdentity[];
  requiresObjectStorageCredentials?: boolean;
  objectStorageBackend?: ObjectStorageBackend;
};

const definitions: CreateActionDefinition[] = [
  {
    id: "instance",
    label: "Launch instance",
    description: "Create a virtual machine from an image and flavor.",
    href: "/compute/instances?create=instance",
    service: "compute",
    policyService: "compute",
    group: "Virtual machines",
    catalogIdentities: [{ serviceType: "compute", serviceName: "nova" }],
  },
  {
    id: "image",
    label: "Upload image",
    description: "Add a bootable image to the project catalog.",
    href: "/compute/images?create=image",
    service: "compute",
    policyService: "image",
    group: "Virtual machines",
    catalogIdentities: [{ serviceType: "image", serviceName: "glance" }],
  },
  {
    id: "key-pair",
    label: "Create key pair",
    description: "Generate or import an SSH public key.",
    href: "/compute/key-pairs?create=key-pair",
    service: "compute",
    policyService: "compute",
    group: "Virtual machines",
    catalogIdentities: [{ serviceType: "compute", serviceName: "nova" }],
  },
  {
    id: "volume",
    label: "Create volume",
    description: "Provision persistent block storage.",
    href: "/compute/volumes?create=volume",
    service: "compute",
    policyService: "volume",
    group: "Block storage",
    catalogIdentities: [
      { serviceType: "volumev3", serviceName: "cinderv3" },
      { serviceType: "volumev3", serviceName: "cinder" },
    ],
  },
  {
    id: "snapshot",
    label: "Create snapshot",
    description: "Capture a point-in-time copy of a volume.",
    href: "/compute/snapshots?create=snapshot",
    service: "compute",
    policyService: "volume",
    group: "Block storage",
    catalogIdentities: [
      { serviceType: "volumev3", serviceName: "cinderv3" },
      { serviceType: "volumev3", serviceName: "cinder" },
    ],
  },
  {
    id: "network",
    label: "Create network",
    description: "Create isolated project network infrastructure.",
    href: "/networking/networks?create=network",
    service: "networking",
    policyService: "network",
    group: "Networking",
    catalogIdentities: [{ serviceType: "network", serviceName: "neutron" }],
  },
  {
    id: "router",
    label: "Create router",
    description: "Connect project subnets and external gateways.",
    href: "/networking/routers?create=router",
    service: "networking",
    policyService: "network",
    group: "Networking",
    catalogIdentities: [{ serviceType: "network", serviceName: "neutron" }],
  },
  {
    id: "port",
    label: "Create port",
    description: "Reserve and configure a network interface.",
    href: "/networking/ports?create=port",
    service: "networking",
    policyService: "network",
    group: "Networking",
    catalogIdentities: [{ serviceType: "network", serviceName: "neutron" }],
  },
  {
    id: "floating-ip",
    label: "Allocate floating IP",
    description: "Allocate a public address and optionally associate it.",
    href: "/networking/floating-ips?create=floating-ip",
    service: "networking",
    policyService: "network",
    group: "Networking",
    catalogIdentities: [{ serviceType: "network", serviceName: "neutron" }],
  },
  {
    id: "security-group",
    label: "Create security group",
    description: "Create a reusable stateful firewall policy.",
    href: "/networking/security-groups?create=security-group",
    service: "networking",
    policyService: "network",
    group: "Networking",
    catalogIdentities: [{ serviceType: "network", serviceName: "neutron" }],
  },
  {
    id: "address-group",
    label: "Create address group",
    description: "Create a reusable set of IP addresses for firewall rules.",
    href: "/networking/address-groups?create=address-group",
    service: "networking",
    policyService: "network",
    group: "Networking",
    catalogIdentities: [{ serviceType: "network", serviceName: "neutron" }],
  },
  {
    id: "load-balancer",
    label: "Create load balancer",
    description: "Provision an Octavia virtual IP for application traffic.",
    href: "/networking/load-balancers?create=load-balancer",
    service: "networking",
    policyService: "load-balancer",
    group: "Traffic delivery",
    catalogIdentities: [
      { serviceType: "load-balancer", serviceName: "octavia" },
    ],
  },
  {
    id: "cluster",
    label: "Create cluster",
    description: "Deploy a Kubernetes cluster from a Magnum template.",
    href: "/kubernetes/clusters?create=cluster",
    service: "kubernetes",
    policyService: "container-infra",
    group: "Kubernetes",
    catalogIdentities: [
      { serviceType: "container-infra", serviceName: "magnum" },
      { serviceType: "container-infrastructure", serviceName: "magnum" },
      {
        serviceType: "container-infrastructure-management",
        serviceName: "magnum",
      },
    ],
  },
  {
    id: "cluster-template",
    label: "Create cluster template",
    description: "Define reusable Kubernetes infrastructure defaults.",
    href: "/kubernetes/templates?create=cluster-template",
    service: "kubernetes",
    policyService: "container-infra",
    group: "Kubernetes",
    catalogIdentities: [
      { serviceType: "container-infra", serviceName: "magnum" },
      { serviceType: "container-infrastructure", serviceName: "magnum" },
      {
        serviceType: "container-infrastructure-management",
        serviceName: "magnum",
      },
    ],
  },
  {
    id: "application-credential",
    label: "Create application credential",
    description: "Create a project-scoped credential for automation.",
    href: "/identity/application-credentials?create=application-credential",
    service: "identity",
    policyService: "identity",
    group: "Identity and access",
    catalogIdentities: [{ serviceType: "identity", serviceName: "keystone" }],
  },
  {
    id: "bucket",
    label: "Create bucket",
    description: "Create an S3-compatible bucket in the active RGW account.",
    href: "/object-storage/buckets?create=bucket",
    service: "object-storage",
    policyService: "object-storage-s3",
    group: "Object Storage",
    catalogIdentities: [
      { serviceType: "object-storage-s3", serviceName: "s3" },
    ],
    requiresObjectStorageCredentials: true,
    objectStorageBackend: "s3",
  },
  {
    id: "role",
    label: "Create IAM role",
    description: "Create an assumable role in the active RGW account.",
    href: "/object-storage/roles?create=role",
    service: "object-storage",
    policyService: "object-storage-s3",
    group: "Access management",
    catalogIdentities: [
      { serviceType: "object-storage-s3", serviceName: "s3" },
    ],
    requiresObjectStorageCredentials: true,
    objectStorageBackend: "s3",
  },
  {
    id: "share",
    label: "Create share",
    description: "Provision a mountable shared file system with Manila.",
    href: "/shared-file-systems/shares?create=share",
    service: "shared-file-system",
    policyService: "share",
    group: "Shared File System",
    catalogIdentities: [
      { serviceType: "sharev2", serviceName: "manilav2" },
      { serviceType: "share", serviceName: "manila" },
    ],
  },
  {
    id: "share-snapshot",
    label: "Create share snapshot",
    description: "Capture a point-in-time copy of a Manila share.",
    href: "/shared-file-systems/snapshots?create=share-snapshot",
    service: "shared-file-system",
    policyService: "share",
    group: "Shared File System",
    catalogIdentities: [
      { serviceType: "sharev2", serviceName: "manilav2" },
      { serviceType: "share", serviceName: "manila" },
    ],
  },
  {
    id: "share-network",
    label: "Create share network",
    description: "Define Neutron placement for Manila share servers.",
    href: "/shared-file-systems/share-networks?create=share-network",
    service: "shared-file-system",
    policyService: "share",
    group: "Shared File System",
    catalogIdentities: [
      { serviceType: "sharev2", serviceName: "manilav2" },
      { serviceType: "share", serviceName: "manila" },
    ],
  },
  {
    id: "security-service",
    label: "Create security service",
    description: "Configure LDAP, Kerberos, or Active Directory for shares.",
    href: "/shared-file-systems/security-services?create=security-service",
    service: "shared-file-system",
    policyService: "share",
    group: "Shared File System",
    catalogIdentities: [
      { serviceType: "sharev2", serviceName: "manilav2" },
      { serviceType: "share", serviceName: "manila" },
    ],
  },
  {
    id: "secret",
    label: "Create secret",
    description: "Store encrypted key material or another protected value.",
    href: "/key-manager/secrets?create=secret",
    service: "key-manager",
    policyService: "key-manager",
    group: "Key Manager",
    catalogIdentities: [
      { serviceType: "key-manager", serviceName: "barbican" },
    ],
  },
  {
    id: "secret-container",
    label: "Create container",
    description: "Group related secrets into a typed Barbican container.",
    href: "/key-manager/containers?create=secret-container",
    service: "key-manager",
    policyService: "key-manager",
    group: "Key Manager",
    catalogIdentities: [
      { serviceType: "key-manager", serviceName: "barbican" },
    ],
  },
  {
    id: "secret-order",
    label: "Generate key",
    description:
      "Ask Barbican to generate symmetric or asymmetric key material.",
    href: "/key-manager/orders?create=secret-order",
    service: "key-manager",
    policyService: "key-manager",
    group: "Key Manager",
    catalogIdentities: [
      { serviceType: "key-manager", serviceName: "barbican" },
    ],
  },
];

function unavailable(message: string): MutationCapability {
  return { status: "unavailable", permission: "unknown", message };
}

function unknown(message: string): MutationCapability {
  return { status: "unknown", permission: "unknown", message };
}

function available(): MutationCapability {
  return {
    status: "available",
    permission: "unknown",
    message:
      "The service is available; your permission will be verified when you submit.",
  };
}

export function buildCreateActions({
  catalog,
  catalogStatus,
  objectStorageRole,
  projectId,
  regionId,
  policy = defaultServicePolicy,
}: {
  catalog: OpenStackCatalogService[] | null;
  catalogStatus: "available" | "authentication-required" | "unavailable";
  objectStorageRole: { status: string; message: string };
  projectId?: string | null;
  regionId?: string | null;
  policy?: ServicePolicy;
}): CreateAction[] {
  const selectedObjectStorageBackend =
    catalog && regionId
      ? (resolveObjectStorageBackend(catalog, regionId, policy)?.backend ??
        null)
      : (enabledObjectStorageBackends(policy, regionId)[0] ?? null);

  return definitions
    .filter(
      (definition) =>
        isServiceEnabled(policy, definition.policyService, regionId) &&
        (!definition.objectStorageBackend ||
          definition.objectStorageBackend === selectedObjectStorageBackend),
    )
    .map((definition) => {
      let capability: MutationCapability;

      if (!projectId) {
        capability = unavailable("Select a project to use this action.");
      } else if (!regionId) {
        capability = unavailable("Select a region to use this action.");
      } else if (catalogStatus === "authentication-required") {
        capability = unavailable("Sign in to use cloud resource actions.");
      } else if (!catalog) {
        capability = unknown("Service availability could not be verified.");
      } else {
        const endpointAvailable = definition.catalogIdentities.some(
          ({ serviceType, serviceName }) =>
            resolveServiceEndpoint(
              catalog,
              regionId,
              serviceType,
              serviceName,
            ) !== null,
        );

        capability = endpointAvailable
          ? available()
          : unavailable(`This service is unavailable in ${regionId}.`);
      }

      if (
        capability.status === "available" &&
        definition.requiresObjectStorageCredentials &&
        objectStorageRole.status !== "active"
      ) {
        capability = unavailable(objectStorageRole.message);
      }

      const {
        catalogIdentities: _,
        requiresObjectStorageCredentials: __,
        objectStorageBackend: ___,
        policyService: ____,
        ...action
      } = definition;
      return { ...action, capability };
    });
}

export function createActionsForService(
  actions: CreateAction[],
  service: CreateActionService,
) {
  return actions.filter((action) => action.service === service);
}

export function isCreateActionRequested(
  value: string | string[] | undefined,
  action: CreateActionId,
) {
  return (Array.isArray(value) ? value[0] : value) === action;
}

export function createActionIntentClearedHref(href: string) {
  const url = new URL(href, "http://localhost");
  if (!url.searchParams.has("create")) return null;
  if (
    url.pathname === "/compute/instances" &&
    url.searchParams.get("create") === "instance"
  ) {
    url.searchParams.delete("bootSnapshot");
  }
  url.searchParams.delete("create");
  return `${url.pathname}${url.search}${url.hash}`;
}
