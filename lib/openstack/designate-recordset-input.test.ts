import { describe, expect, it } from "vitest";
import {
  normalizeRecordsetValues,
  ownsEditableRecordset,
  recordsetMutationSchema,
  resolveRecordsetName,
} from "@/lib/openstack/designate-recordset-input";

describe("Designate recordset input", () => {
  const zone = "Example.test.";
  it.each([
    ["@", "Example.test."],
    ["example.test", "Example.test."],
    ["WWW", "www.Example.test."],
    ["WWW.example.test", "www.Example.test."],
    ["www.example.test.", "www.Example.test."],
    ["_acme-challenge.www", "_acme-challenge.www.Example.test."],
    ["*.www", "*.www.Example.test."],
    ["badexample.test.", null],
    ["www.example.test.other.", null],
    ["www.*", null],
    ["www..test", null],
    ["a".repeat(64), null],
  ])("resolves %s within the selected zone", (name, expected) => {
    expect(resolveRecordsetName(name, zone)).toBe(expected);
  });

  it.each([
    [false, true],
    [true, false],
    [null, true],
    [undefined, true],
  ] as const)(
    "keeps standard API rows eligible unless explicitly managed (%s)",
    (managed, editable) => {
      expect(
        ownsEditableRecordset(
          { project_id: "project", type: "A", managed },
          "project",
        ),
      ).toBe(editable);
    },
  );

  it("uses the appropriate address family without adding prefixes", () => {
    expect(normalizeRecordsetValues("A", ["192.0.2.10", "192.0.2.11"])).toEqual(
      ["192.0.2.10", "192.0.2.11"],
    );
    expect(normalizeRecordsetValues("A", ["2001:db8::10"])).toBeNull();
    expect(normalizeRecordsetValues("AAAA", ["2001:db8::10"])).toEqual([
      "2001:db8::10",
    ]);
    expect(normalizeRecordsetValues("AAAA", ["2001:db8::/32"])).toBeNull();
    expect(normalizeRecordsetValues("AAAA", ["192.0.2.10"])).toBeNull();
  });

  it("requires one absolute CNAME target and preserves MX preferences", () => {
    expect(normalizeRecordsetValues("CNAME", ["www.example.org"])).toEqual([
      "www.example.org.",
    ]);
    expect(normalizeRecordsetValues("CNAME", ["www"])).toBeNull();
    expect(
      normalizeRecordsetValues("CNAME", ["a.example.org.", "b.example.org."]),
    ).toBeNull();
    expect(
      normalizeRecordsetValues("MX", [
        "10 mail.example.org",
        "65535 backup.example.org.",
      ]),
    ).toEqual(["10 mail.example.org.", "65535 backup.example.org."]);
    expect(normalizeRecordsetValues("MX", ["0 ."])).toEqual(["0 ."]);
    expect(normalizeRecordsetValues("MX", ["1 ."])).toBeNull();
    expect(
      normalizeRecordsetValues("MX", ["65536 mail.example.org."]),
    ).toBeNull();
  });

  it("preserves quoted TXT segments and rejects embedded record separators", () => {
    const txt = ['"v=spf1 -all"', '"first  segment " "second segment"'];
    expect(normalizeRecordsetValues("TXT", txt)).toEqual(txt);
    expect(
      recordsetMutationSchema.safeParse({
        operation: "create",
        fields: { name: "@", type: "TXT", records: ["one\ntwo"] },
      }).success,
    ).toBe(false);
  });
});
