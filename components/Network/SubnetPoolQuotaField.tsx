import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function SubnetPoolQuotaField({
  id,
  ipVersion,
  value,
  onChange,
  disabled,
  error,
  optional = false,
}: {
  id: string;
  ipVersion: 4 | 6;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  error?: string;
  optional?: boolean;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>Default prefix quota</Label>
      <Input
        id={id} inputMode="numeric" value={value}
        placeholder={optional ? "No limit" : undefined}
        required={!optional} disabled={disabled}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${id}-units ${id}-error` : `${id}-units`}
        onChange={(event) => onChange(event.target.value)}
      />
      <p id={`${id}-units`} className="text-xs text-muted-foreground">
        {ipVersion === 4 ? "IPv4 addresses." : "IPv6 /64 units; a /63 uses 2 units."} 0 means no pool quota.
      </p>
      {error ? <p id={`${id}-error`} role="alert" className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}
