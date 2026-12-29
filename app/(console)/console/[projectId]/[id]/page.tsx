import { getSession } from "@/lib/session";
import { getRemoteConsoleAction } from "@/lib/openstack/console-actions";
import { ConsoleUnavailable } from "./ConsoleUnavailable";
import { ConsoleWindow } from "./ConsoleWindow";

export const metadata = {
  title: "Console",
};

interface ConsolePageProps {
  params: Promise<{ projectId: string; id: string }>;
  searchParams: Promise<{ protocol?: string | string[]; region?: string | string[] }>;
}

export default async function ConsolePage({ params, searchParams }: ConsolePageProps) {
  const { projectId, id } = await params;
  const { protocol = "vnc", region } = await searchParams;

  const regionId = region ?? (await getSession()).regionId;
  if (typeof regionId !== "string") {
    return <ConsoleUnavailable message="No valid region was selected for this console." />;
  }
  const result = await getRemoteConsoleAction({ projectId, regionId }, id, protocol);
  if (!result.ok) return <ConsoleUnavailable message={result.error.message} />;
  const { connection, name, ipv4, protocol: activeProtocol } = result.data;

  return (
    <ConsoleWindow
      key={JSON.stringify([regionId, projectId, id, activeProtocol])}
      serverId={id}
      projectId={projectId}
      serverName={name}
      regionId={regionId}
      ipv4={ipv4}
      protocol={activeProtocol}
      initialConnection={connection}
    />
  );
}
