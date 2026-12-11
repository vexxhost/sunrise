import { z } from "zod";
import type { OperationOutcome } from "@/lib/operation-messages";

export const notificationServiceNames = {
  compute: "Compute",
  image: "Images",
  volume: "Block Storage",
  "load-balancer": "Load Balancing",
  dns: "DNS",
  "container-infra": "Kubernetes",
  "key-manager": "Key Manager",
  share: "Shared File System",
  "object-storage": "Object Storage",
} as const;

export type NotificationServiceName = (typeof notificationServiceNames)[keyof typeof notificationServiceNames];
type NotificationService = keyof typeof notificationServiceNames;
export const notificationServiceIds = Object.keys(notificationServiceNames) as NotificationService[];
export const notificationMuteOutcomes = [
  "succeeded", "review-required", "failed", "unverified",
] as const satisfies readonly OperationOutcome[];

export const notificationMuteRulesSchema = z.object({
  services: z.array(z.enum(notificationServiceIds)).max(notificationServiceIds.length),
  outcomes: z.array(z.enum(notificationMuteOutcomes)).max(notificationMuteOutcomes.length),
}).transform(({ services, outcomes }) => ({
  services: notificationServiceIds.filter((service) => services.includes(service)),
  outcomes: notificationMuteOutcomes.filter((outcome) => outcomes.includes(outcome)),
}));

export type NotificationMuteRules = z.output<typeof notificationMuteRulesSchema>;
export const emptyNotificationMuteRules: NotificationMuteRules = { services: [], outcomes: [] };
export type NotificationMuteChange = { muted: boolean } | { rules: NotificationMuteRules };

export function isNotificationMuted(
  muted: boolean,
  rules: NotificationMuteRules,
  service: NotificationServiceName,
  outcome: OperationOutcome,
) {
  return muted || rules.outcomes.includes(outcome) ||
    rules.services.some((id) => notificationServiceNames[id] === service);
}
