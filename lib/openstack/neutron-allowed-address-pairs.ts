import { ipAddressRange, isIpv4Address } from "@/lib/network-address";

const IPV4_MULTICAST_START = BigInt("0xe0000000");
const IPV4_MULTICAST_END = BigInt("0xefffffff");
const IPV6_MULTICAST_START = BigInt("0xff000000000000000000000000000000");
const IPV6_MULTICAST_END = BigInt("0xffffffffffffffffffffffffffffffff");

export function isMulticastIpAddressOrCidr(value: string) {
  const range = ipAddressRange(value);
  if (!range) return false;
  if (range.bits === 32) {
    if (range.prefix === 0 && range.start === BigInt(0)) return false;
    return (
      range.start <= IPV4_MULTICAST_END &&
      range.end >= IPV4_MULTICAST_START
    );
  }
  return (
    range.start <= IPV6_MULTICAST_END &&
    range.end >= IPV6_MULTICAST_START
  );
}

export function isMulticastMacAddress(value: string) {
  const address = value.trim();
  if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(address)) return false;
  return (Number.parseInt(address.slice(0, 2), 16) & 1) === 1;
}

export type AllowedAddressPairMulticastErrors = {
  ipAddress?: string;
  macAddress?: string;
};

export function getAllowedAddressPairMulticastErrors(pair: {
  ipAddress: string;
  macAddress: string;
}): AllowedAddressPairMulticastErrors {
  return {
    ...(isMulticastIpAddressOrCidr(pair.ipAddress)
      ? {
          ipAddress:
            "Multicast IP addresses and overlapping CIDRs are not supported.",
        }
      : {}),
    ...(isMulticastMacAddress(pair.macAddress)
      ? { macAddress: "Multicast MAC addresses are not supported." }
      : {}),
  };
}

export function hasRejectedMulticastAllowedAddressPair(
  pairs: Array<{ ipAddress: string; macAddress: string }>,
) {
  return pairs.some((pair) => {
    const errors = getAllowedAddressPairMulticastErrors(pair);
    return Boolean(errors.ipAddress || errors.macAddress);
  });
}

export function isEntireIpv4AddressSpace(value: string) {
  const [address, prefix, ...rest] = value.trim().split("/");
  return (
    rest.length === 0 &&
    prefix !== undefined &&
    /^\d+$/.test(prefix) &&
    Number(prefix) === 0 &&
    isIpv4Address(address ?? "")
  );
}
