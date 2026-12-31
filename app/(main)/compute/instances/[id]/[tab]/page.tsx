import { redirect } from "next/navigation";
import { InstanceDetailPage } from "../InstanceDetailPage";
import {
  instanceTabHref,
  isInstanceDetailTab,
  readInstanceLinkScope,
  type InstanceLinkScopeParams,
} from "@/lib/openstack/nova-instance-navigation";

interface Params {
  id: string;
  tab: string;
}

export default async function InstanceTab({
  params,
  searchParams,
}: {
  params: Promise<Params>;
  searchParams: Promise<InstanceLinkScopeParams>;
}) {
  const { id, tab } = await params;
  const linkScope = readInstanceLinkScope(await searchParams);

  if (!isInstanceDetailTab(tab) && linkScope !== null) {
    redirect(instanceTabHref(id, "overview", linkScope));
  }

  return (
    <InstanceDetailPage
      id={id}
      activeTab={isInstanceDetailTab(tab) ? tab : "overview"}
      linkScope={linkScope}
    />
  );
}
