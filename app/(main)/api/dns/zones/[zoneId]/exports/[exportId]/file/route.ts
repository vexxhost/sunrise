import { unstable_rethrow } from "next/navigation";
import { getDesignateZoneExportFile } from "@/lib/openstack/designate-export-server";
import { OpenStackRequestError } from "@/lib/openstack/request";

const noCache = { "Cache-Control": "private, no-store" };

export async function GET(
  request: Request,
  { params }: { params: Promise<{ zoneId: string; exportId: string }> },
) {
  const { searchParams } = new URL(request.url);
  const projectId = searchParams.get("project");
  const regionId = searchParams.get("region");
  if (!projectId || !regionId)
    return new Response(null, { status: 400, headers: noCache });
  const { zoneId, exportId } = await params;
  try {
    const { body, filename } = await getDesignateZoneExportFile(
      { projectId, regionId },
      zoneId,
      exportId,
      request.signal,
    );
    return new Response(body, {
      headers: {
        ...noCache,
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cross-Origin-Resource-Policy": "same-origin",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    unstable_rethrow(error);
    const status =
      error instanceof OpenStackRequestError &&
      error.status >= 400 &&
      error.status < 500
        ? error.status
        : 502;
    return new Response(null, { status, headers: noCache });
  }
}
