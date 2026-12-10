export function isIpv4Address(value: string) {
  const octets = value.split(".");
  return (
    octets.length === 4 &&
    octets.every(
      (octet) => /^(0|[1-9]\d{0,2})$/.test(octet) && Number(octet) <= 255,
    )
  );
}

export function detectIpVersion(value: string): 0 | 4 | 6 {
  const address = value.trim();
  if (isIpv4Address(address)) return 4;

  if (!address.includes(":") || address.includes("%") || /\s/.test(address)) {
    return 0;
  }

  try {
    const parsed = new URL(`http://[${address}]/`);
    return parsed.hostname.startsWith("[") ? 6 : 0;
  } catch {
    return 0;
  }
}

export function getCidrPrefixLength(value: string): number | null {
  const [, prefix, ...rest] = value.trim().split("/");
  if (rest.length || prefix === undefined || !/^\d+$/.test(prefix)) {
    return null;
  }
  return Number(prefix);
}

export function getCidrValidationError(
  value: string,
  expectedVersion: 4 | 6,
  options: { require64?: boolean } = {},
) {
  const cidr = value.trim();
  if (!cidr) return null;

  const [address, prefix, ...rest] = cidr.split("/");
  const version = detectIpVersion(address ?? "");
  const prefixLength = getCidrPrefixLength(cidr);
  const maxPrefixLength = version === 4 ? 32 : 128;

  if (
    !version ||
    rest.length ||
    prefix === undefined ||
    prefixLength === null ||
    prefixLength > maxPrefixLength
  ) {
    const example = expectedVersion === 6 ? "2001:db8::/64" : "10.0.0.0/24";
    return `Enter a valid IPv${expectedVersion} CIDR, such as ${example}.`;
  }

  if (version !== expectedVersion) {
    return `Enter an IPv${expectedVersion} CIDR for the selected IP version.`;
  }

  if (options.require64 && prefixLength !== 64) {
    return "A /64 prefix is required for SLAAC and DHCPv6 stateless addressing.";
  }

  return null;
}

function ipv4Value(value: string): bigint | null {
  if (!isIpv4Address(value)) return null;
  return value.split(".").reduce((result, octet) => (result << BigInt(8)) | BigInt(octet), BigInt(0));
}

function ipv6Value(input: string): bigint | null {
  const lower = input.toLowerCase();
  const lastColon = lower.lastIndexOf(":");
  const suffix = ipv4Value(lower.slice(lastColon + 1));
  const value = suffix === null ? lower : `${lower.slice(0, lastColon + 1)}${(suffix >> BigInt(16)).toString(16)}:${(suffix & BigInt("0xffff")).toString(16)}`;
  const halves = value.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves[1] ? halves[1].split(":") : [];
  const missing = 8 - left.length - right.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const segments = [...left, ...Array.from({ length: missing }, () => "0"), ...right];
  if (segments.some((segment) => !/^[0-9a-f]{1,4}$/.test(segment))) return null;
  return segments.reduce((result, segment) => (result << BigInt(16)) | BigInt(`0x${segment}`), BigInt(0));
}

export function ipAddressRange(value: string) {
  const [address, prefixText, ...rest] = value.trim().split("/");
  if (!address || rest.length || (prefixText !== undefined && !/^\d+$/.test(prefixText))) return null;
  const ipv4 = ipv4Value(address);
  const bits = ipv4 === null ? 128 : 32;
  const parsedAddress = ipv4 ?? ipv6Value(address);
  const prefix = prefixText === undefined ? bits : Number(prefixText);
  if (parsedAddress === null || !Number.isInteger(prefix) || prefix < 0 || prefix > bits) return null;
  const hostBits = BigInt(bits - prefix);
  const start = (parsedAddress >> hostBits) << hostBits;
  const end = start + (BigInt(1) << hostBits) - BigInt(1);
  return { bits, prefix, address: parsedAddress, start, end };
}
