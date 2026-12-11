import { describe, expect, it } from "vitest";
import {
  emptyNotificationMuteRules,
  isNotificationMuted,
  notificationServiceNames,
  type NotificationMuteRules,
} from "./notification-preferences";
import { createOperationMessage, operationMessageDetails } from "./operation-messages";

describe("notification mute rules", () => {
  it("announces by default and lets global mute override the granular rules", () => {
    for (const service of Object.values(notificationServiceNames)) {
      expect(isNotificationMuted(false, emptyNotificationMuteRules, service, "succeeded")).toBe(false);
      expect(isNotificationMuted(true, emptyNotificationMuteRules, service, "failed")).toBe(true);
    }
  });

  it("mutes the union of selected services and outcomes, leaving other alerts alone", () => {
    const rules: NotificationMuteRules = { services: ["compute"], outcomes: ["succeeded"] };
    expect(isNotificationMuted(false, rules, "Compute", "failed")).toBe(true);
    expect(isNotificationMuted(false, rules, "Object Storage", "succeeded")).toBe(true);
    expect(isNotificationMuted(false, rules, "Object Storage", "failed")).toBe(false);
    expect(isNotificationMuted(false, rules, "Block Storage", "review-required")).toBe(false);
    expect(isNotificationMuted(false, rules, "DNS", "unverified")).toBe(false);
  });

  it("classifies Glance uploads separately from Nova and S3", () => {
    const scope = { projectId: "project-a", regionId: "RegionOne" };
    const categories = [
      ["glance-image-upload", "Images", true],
      ["instance-launch", "Compute", false],
      ["s3-bucket-create", "Object Storage", false],
    ] as const;
    for (const [kind, expectedName, muted] of categories) {
      const message = createOperationMessage({ kind, scope, resourceId: "resource-id", name: "test" }, 1_000, 1);
      const { serviceName } = operationMessageDetails(message);
      expect(serviceName).toBe(expectedName);
      expect(isNotificationMuted(false, { services: ["image"], outcomes: [] }, serviceName, "succeeded")).toBe(muted);
    }
  });
});
