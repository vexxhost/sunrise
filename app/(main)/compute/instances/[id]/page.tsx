import { redirect } from "next/navigation";
import { InstanceDetailPage } from "./InstanceDetailPage";
import {
  instanceTabHref,
  readInstanceLinkScope,
  type InstanceLinkScopeParams,
} from "@/lib/openstack/nova-instance-navigation";

interface Params {
  id: string;
}

export default async function Instance({
  params,
  searchParams,
}: {
  params: Promise<Params>;
  searchParams: Promise<InstanceLinkScopeParams>;
}) {
  const { id } = await params;
  const linkScope = readInstanceLinkScope(await searchParams);
  if (linkScope === null)
    return <InstanceDetailPage id={id} activeTab="overview" linkScope={null} />;
  redirect(instanceTabHref(id, "overview", linkScope));
}
