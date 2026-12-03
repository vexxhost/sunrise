import { ServiceLayout } from "@/components/ServiceLayout";
import { ConfiguredService } from "@/components/services/ServiceGuards";

const dnsSidebarSections = [
  {
    items: [{ name: "Overview", href: "/dns", icon: "Gauge" }],
  },
  {
    title: "DNS",
    items: [
      { name: "Zones", href: "/dns/zones", icon: "Globe" },
      { name: "Shared Zones", href: "/dns/shared-zones", icon: "Share2" },
      { name: "Transfers", href: "/dns/transfers", icon: "ArrowRightLeft" },
      { name: "Recordsets", href: "/dns/recordsets", icon: "FileText" },
      { name: "Imports", href: "/dns/imports", icon: "Upload" },
    ],
  },
];

export default function DNSLayout({ children }: { children: React.ReactNode }) {
  return (
    <ConfiguredService id="dns">
      <ServiceLayout sidebarSections={dnsSidebarSections}>
        {children}
      </ServiceLayout>
    </ConfiguredService>
  );
}
