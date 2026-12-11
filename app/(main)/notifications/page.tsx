import type { Metadata } from "next";
import { NotificationHistory } from "@/components/operations/NotificationHistory";

export const metadata: Metadata = { title: "Notifications" };

export default function NotificationsPage() {
  return <NotificationHistory />;
}
