import { describe, expect, it } from "vitest";
import {
  appendNovaServerPage,
  type NovaServerCollection,
} from "./nova-server-pages";
import type { Server } from "@/types/openstack";

const server = (id: string, status = "ACTIVE") => ({ id, status }) as Server;
const collection: NovaServerCollection = {
  generation: "initial",
  nextCursor: "second",
  loadedCursors: [],
  servers: [server("a", "DELETING"), server("b")],
};
const request = { generation: "initial", cursor: "second" };

describe("appendNovaServerPage", () => {
  it("appends only new IDs without overwriting polled or pending deletion rows", () => {
    expect(
      appendNovaServerPage(collection, request, {
        servers: [server("a"), server("c"), server("c")],
        nextCursor: "third",
      }),
    ).toEqual({
      ...collection,
      servers: [...collection.servers, server("c")],
      loadedCursors: ["second"],
      nextCursor: "third",
    });
  });

  it("does not append a response from before a refresh or an already advanced cursor", () => {
    const refreshed = { ...collection, generation: "refresh" };
    const advanced = { ...collection, nextCursor: "third" };
    const page = { servers: [server("c")], nextCursor: null };
    expect(appendNovaServerPage(refreshed, request, page)).toBe(refreshed);
    expect(appendNovaServerPage(advanced, request, page)).toBe(advanced);
    expect(appendNovaServerPage(undefined, request, page)).toBeUndefined();
  });

  it("keeps loaded rows when a full Nova page is followed by an empty final page", () => {
    expect(
      appendNovaServerPage(collection, request, {
        servers: [],
        nextCursor: null,
      }),
    ).toEqual({
      ...collection,
      nextCursor: null,
      loadedCursors: ["second"],
    });
  });
});
