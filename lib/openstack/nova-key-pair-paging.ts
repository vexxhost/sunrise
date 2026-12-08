import { z } from "zod";
import { OpenStackPayloadError } from "./request";

export async function collectNovaKeyPairs<T extends { name: string }>(
  readPage: (path: string) => Promise<unknown>,
  keyPair: z.ZodType<T>,
) {
  const keyPairPage = z.object({
    keypairs: z.array(z.object({ keypair: keyPair })),
    keypairs_links: z.array(z.object({ rel: z.string() })).optional(),
  });
  const query = new URLSearchParams({ limit: "1000" });
  const keys = new Map<string, T>();

  for (let page = 0; page < 100; page++) {
    const { keypairs, keypairs_links } = keyPairPage.parse(
      await readPage(`/os-keypairs?${query}`),
    );
    for (const { keypair } of keypairs) {
      if (keys.has(keypair.name)) {
        throw new OpenStackPayloadError("Repeated Nova key pair");
      }
      keys.set(keypair.name, keypair);
    }

    if (!keypairs_links?.some(({ rel }) => rel === "next"))
      return [...keys.values()];
    const marker = keypairs.at(-1)?.keypair.name;
    if (!marker)
      throw new OpenStackPayloadError("Missing Nova key pair marker");
    // Follow the marker without inheriting the link's endpoint or user filter.
    query.set("marker", marker);
  }
  throw new OpenStackPayloadError(
    "Nova key pair pagination exceeded its page budget",
  );
}

export async function collectNovaKeyPairNames(
  readPage: (path: string) => Promise<unknown>,
) {
  const keys = await collectNovaKeyPairs(
    readPage,
    z.object({ name: z.string().min(1) }),
  );
  return keys.map(({ name }) => name);
}
