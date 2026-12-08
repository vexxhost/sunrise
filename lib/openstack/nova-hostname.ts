import { z } from "zod";

export const NOVA_HOSTNAME_MICROVERSION = "2.90";
export const NOVA_FQDN_MICROVERSION = "2.94";
export const NOVA_CUSTOM_HOSTNAME_SINGLE_INSTANCE =
  "A custom hostname can be set for only one instance per launch.";

const hostnameLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

export const novaHostname = z
  .string()
  .trim()
  .max(253, "Enter a hostname of at most 253 characters.")
  .refine(
    (value) => value.split(".").every((label) => hostnameLabel.test(label)),
    "Enter a hostname such as web-01 or web-01.example.org, without a trailing dot.",
  );

export function novaHostnameNeedsFqdnVersion(hostname: string) {
  // The original Nova schema requires at least two characters.
  return hostname.length === 1 || hostname.includes(".");
}
