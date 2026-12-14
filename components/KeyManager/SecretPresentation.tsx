import { Badge } from "@/components/ui/badge";
import {
  formatUtcTimestamp,
  normalizeOpenStackTimestamp,
} from "@/lib/openstack/time";
import type { BarbicanSecret } from "@/types/openstack";

export function secretDisplayName(secret: BarbicanSecret) {
  return secret.name || "Unnamed secret";
}

export function SecretStatus({ status }: { status: string }) {
  return (
    <Badge
      variant={status === "ACTIVE" ? "secondary" : "outline"}
      className="max-w-full whitespace-normal wrap-anywhere"
    >
      {status}
    </Badge>
  );
}

export function secretExpirationValue(expiration: string | null) {
  if (!expiration) return undefined;
  const timestamp = Date.parse(normalizeOpenStackTimestamp(expiration));
  return Number.isNaN(timestamp)
    ? undefined
    : new Date(timestamp).toISOString();
}

export function SecretExpiration({
  expiration,
}: {
  expiration: string | null;
}) {
  const timestamp = secretExpirationValue(expiration);
  if (!timestamp) return expiration ? "Unknown" : "Never";
  return <time dateTime={timestamp}>{formatUtcTimestamp(timestamp)}</time>;
}
