import { describe, expect, it } from "vitest";
import {
  isSrvRecordsetName,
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

  it.each([
    ["_sip._tcp", true],
    ["_sip._udp.branch", true],
    ["@", false],
    ["sip._tcp", false],
    ["_sip.tcp", false],
    ["_sip._", false],
  ] as const)("validates the SRV owner %s", (name, expected) => {
    expect(isSrvRecordsetName(resolveRecordsetName(name, zone)!)).toBe(
      expected,
    );
  });

  it("normalizes the three SRV numbers and absolute targets", () => {
    expect(
      normalizeRecordsetValues("SRV", [
        "0010\t5  5060 sip.example.org",
        "0 65535 65535 backup.example.org.",
      ]),
    ).toEqual([
      "10 5 5060 sip.example.org.",
      "0 65535 65535 backup.example.org.",
    ]);
  });

  it.each([
    "65536 0 5060 sip.example.org.",
    "10 65536 5060 sip.example.org.",
    "10 0 65536 sip.example.org.",
    "10 -1 5060 sip.example.org.",
    "10 0 5060",
    "10 0 5060 sip",
  ])("rejects malformed SRV value %s", (value) => {
    expect(normalizeRecordsetValues("SRV", [value])).toBeNull();
  });

  it("accepts CAA properties with or without zone-file quotes", () => {
    expect(
      normalizeRecordsetValues("CAA", [
        '000 ISSUE "letsencrypt.org"',
        "128 issuewild letsencrypt.org",
        "255 issue letsencrypt.org",
        '0 iodef "mailto:dns@example.org"',
      ]),
    ).toEqual([
      "0 issue letsencrypt.org",
      "128 issuewild letsencrypt.org",
      "255 issue letsencrypt.org",
      "0 iodef mailto:dns@example.org",
    ]);
  });

  it("normalizes each CAA issuer separator without changing iodef URLs", () => {
    const records = [
      '0 issue "letsencrypt.org; validationmethods = dns-01"',
      "128 issuewild letsencrypt.org \t;  accounturi=https://example.org/account/1;validationmethods=dns-01",
      '0 iodef "https://example.org/report;a=b"',
    ];
    const normalized = [
      "0 issue letsencrypt.org; validationmethods=dns-01",
      "128 issuewild letsencrypt.org; accounturi=https://example.org/account/1; validationmethods=dns-01",
      "0 iodef https://example.org/report;a=b",
    ];
    expect(normalizeRecordsetValues("CAA", records)).toEqual(normalized);
    expect(normalizeRecordsetValues("CAA", normalized)).toEqual(normalized);
  });

  it.each([
    ["mailto:dns+caa@example.org", "mailto:dns+caa@example.org"],
    [
      "http://example.org/report?source=ca",
      "http://example.org/report?source=ca",
    ],
    ["https://example.org", "https://example.org/"],
    ["https://example.org?source=ca", "https://example.org/?source=ca"],
  ])("validates the IODEF URL %s", (url, expected) => {
    expect(normalizeRecordsetValues("CAA", ["0 iodef " + url])).toEqual([
      "0 iodef " + expected,
    ]);
  });

  it.each([
    "256 issue letsencrypt.org",
    "-1 issue letsencrypt.org",
    "0 unknown letsencrypt.org",
    "0 issue",
    '0 issue "letsencrypt.org',
    '0 issue ""',
    "0 issue https://example.org/",
    "0 issuewild -example.org",
    "0 issue example.org;validationmethods",
    "0 issue example.org;validationmethods=",
    "0 issue example.org;",
    "0 issue example.org;;validationmethods=dns-01",
    "0 iodef ftp://example.org/report",
    "0 iodef https:///report",
    "0 iodef https://example..org/report",
    "0 iodef https://user@example.org/report",
    "0 iodef https://example.org:8443/report",
    '0 iodef "https://example.org/bad path"',
    "0 iodef mailto:example.org",
    "0 iodef mailto:dns@@example.org",
    "0 iodef mailto:dns@example.org.",
  ])("rejects malformed CAA value %s", (value) => {
    expect(normalizeRecordsetValues("CAA", [value])).toBeNull();
  });
});
