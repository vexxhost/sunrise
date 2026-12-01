import { ServiceLayout } from "@/components/ServiceLayout";
import { ConfiguredService } from "@/components/services/ServiceGuards";

const dnsSidebarSections = [
  {
    items: [{ name: "Overview", href: "/dns", icon: "Gauge" }],
  },
  {
    title: "DNS",
    items: [{ name: "Zones", href: "/dns/zones", icon: "Globe" }],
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
