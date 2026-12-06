import { describe, expect, it, vi } from "vitest";
import {
  isSrvRecordsetName,
  normalizeRecordsetValues,
  ownsEditableRecordset,
  recordsetLookupSchema,
  recordsetMutationSchema,
  recordsetOwnerError,
  recordsetPageCursorSchema,
  resolveRecordsetName,
} from "@/lib/openstack/designate-recordset-input";

describe("Designate recordset page cursors", () => {
  const zoneId = "a86dba58-0043-4cc6-a1bb-69d5e86f3ca3";
  const id = "f7b10e9b-0cae-4a91-b162-562bc6096648";
  const marker = `${zoneId}:${id}`;
  it.each(["after", "before"])(
    "parses a %s cursor with both resource IDs",
    (direction) => {
      expect(
        recordsetPageCursorSchema.parse({ [direction]: marker.toUpperCase() }),
      ).toEqual({
        direction,
        marker: { zoneId, id },
      });
    },
  );
  it("uses the first page when no marker is present", () => {
    expect(recordsetPageCursorSchema.parse({})).toBeUndefined();
  });
  it.each([
    { after: id },
    { before: `${marker}:extra` },
    { after: [marker, marker] },
    { after: marker, before: marker },
  ])("rejects malformed or ambiguous cursors: %j", (input) => {
    expect(recordsetPageCursorSchema.safeParse(input).success).toBe(false);
  });
});

describe("Designate project recordset filters", () => {
  it.each(["all", "ACTIVE", "PENDING", "ERROR"])(
    "accepts the recordset status %s alongside the other filters",
    (status) => {
      expect(
        recordsetLookupSchema.parse({
          name: "www.example.org",
          type: "A",
          address: "192.0.2.10",
          status,
        }),
      ).toEqual({
        name: "www.example.org.",
        type: "A",
        address: "192.0.2.10",
        status,
      });
    },
  );

  it.each([
    [" 192.0.2.10 ", "192.0.2.10"],
    ["2001:0DB8:0000:0000:0000:0000:0000:0010", "2001:db8::10"],
    ["::ffff:192.0.2.42", "::ffff:c000:22a"],
    ["", undefined],
  ])("normalizes the lookup address %s", (address, expected) => {
    expect(recordsetLookupSchema.parse({ address }).address).toBe(expected);
  });

  it.each([
    [" WWW.Example.org ", "www.example.org."],
    ["_sip._tcp.example.org.", "_sip._tcp.example.org."],
    ["*.example.org", "*.example.org."],
    ["", ""],
  ])("normalizes the exact owner name %s", (name, expected) => {
    expect(recordsetLookupSchema.parse({ name })).toEqual({
      name: expected,
      type: "all",
    });
  });

  it.each([
    [" API ", "api"],
    [" ACME-Challenge. ", "acme-challenge."],
    ["_SIP._TCP", "_sip._tcp"],
    [" ", ""],
  ])(
    "normalizes a literal name fragment %s without appending a dot",
    (name, expected) => {
      expect(
        recordsetLookupSchema.parse({ name, nameMatch: "contains" }),
      ).toEqual({
        name: expected,
        nameMatch: "contains",
        type: "all",
      });
    },
  );

  it.each([
    { name: "%" },
    { name: "www" },
    { name: ["www.example.org", "other.example.org"] },
    { name: "a".repeat(64) + ".example.org" },
    { name: "*api*", nameMatch: "contains" },
    { name: "api%prod", nameMatch: "contains" },
    { name: "api prod", nameMatch: "contains" },
    { name: "a".repeat(255), nameMatch: "contains" },
    { nameMatch: ["contains", "exact"] },
    { nameMatch: "regex" },
    { type: ["A", "AAAA"] },
    { type: "unknown" },
    { status: "DELETED" },
    { status: ["ACTIVE", "PENDING"] },
    { address: ["192.0.2.10", "192.0.2.11"] },
    { address: "192.0.2.10/32" },
    { address: "2001:db8::10/128" },
    { address: "fe80::1%eth0" },
    { address: "192.0.2.10", type: "AAAA" },
    { address: "2001:db8::10", type: "A" },
    { address: "192.0.2.10", type: "PTR" },
  ])("rejects invalid filters %j", (filters) => {
    expect(recordsetLookupSchema.safeParse(filters).success).toBe(false);
  });

  it.each(["CERT", "NAPTR", "SOA", "SPF", "SSHFP", "TLSA"])(
    "allows %s in lookup without enabling mutations",
    (type) => {
      expect(recordsetLookupSchema.parse({ type })).toEqual({ name: "", type });
      expect(
        ownsEditableRecordset(
          { name: "example.test.", project_id: "project", type },
          "project",
        ),
      ).toBe(false);
    },
  );
});

describe.each(["HTTPS", "SVCB"] as const)("%s recordset input", (type) => {
  it("round-trips an exported parameter value without losing ECH padding", () => {
    expect(
      normalizeRecordsetValues(type, [
        '0001  target.example.test.\talpn="h2,h3" port="8443" ech="YQ==" no-default-alpn',
      ]),
    ).toEqual([
      "1 target.example.test. alpn=h2,h3 port=8443 ech=YQ== no-default-alpn",
    ]);
  });

  it("accepts service-mode records with multiple priorities", () => {
    const records = [
      "1 primary.example.test. alpn=h2",
      "2 edge.example.test. port=8443",
    ];
    expect(normalizeRecordsetValues(type, records)).toEqual(records);
  });

  it("accepts one alias but not a mixture that would silently ignore service records", () => {
    const alias = "0 edge.example.test.";
    expect(normalizeRecordsetValues(type, [alias])).toEqual([alias]);
    expect(
      normalizeRecordsetValues(type, [
        alias,
        "1 service.example.test. alpn=h2",
      ]),
    ).toBeNull();
    expect(
      normalizeRecordsetValues(type, [alias, "0 other.example.test."]),
    ).toBeNull();
  });

  it.each([
    "65536 edge.example.test. port=443",
    "1 edge.example.test port=443",
    "1 192.0.2.10. port=443",
    "1 https://example.test/ port=443",
    "1 . alpn=h2",
    "0 edge.example.test. port=443",
    "1 edge.example.test. alpn=h2 alpn=h3",
    "1 edge.example.test. port=65536",
    "1 edge.example.test. no-default-alpn",
    "1 edge.example.test. alpn=h2 no-default-alpn=yes",
    '1 edge.example.test. alpn="h2',
    "1 edge.example.test. alpn=h2\nextra",
  ])("rejects malformed or ambiguous values: %s", (value) => {
    expect(normalizeRecordsetValues(type, [value])).toBeNull();
  });
});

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

  const reverseV4 = "2.0.192.in-addr.arpa.";
  const reverseV6 = "8.b.d.0.1.0.0.2.ip6.arpa.";
  const v6Owner = "2.4." + "0.".repeat(22) + reverseV6;
  it.each([
    ["192.0.2.42", reverseV4, "42." + reverseV4],
    ["192.0.2.42", "2.0.192.IN-ADDR.ARPA.", "42.2.0.192.IN-ADDR.ARPA."],
    ["42", reverseV4, "42." + reverseV4],
    ["42." + reverseV4, reverseV4, "42." + reverseV4],
    ["@", "42." + reverseV4, "42." + reverseV4],
    ["192.0.2.129", "129." + reverseV4, "129." + reverseV4],
    ["2001:db8::42", reverseV6, v6Owner],
    ["2001:0DB8:0000:0000:0000:0000:0000:0042", reverseV6, v6Owner],
    ["::", "ip6.arpa.", "0.".repeat(32) + "ip6.arpa."],
    [
      "::ffff:192.0.2.42",
      "ip6.arpa.",
      "a.2.2.0.0.0.0.c.f.f.f.f." + "0.".repeat(20) + "ip6.arpa.",
    ],
    ["192.0.3.42", reverseV4, null],
    ["42.3.0.192.in-addr.arpa", reverseV4, null],
    ["42." + reverseV4.slice(0, -1), reverseV6, null],
    ["192.0.2.42", reverseV6, null],
    ["2001:db8::42", reverseV4, null],
    ["2001:db9::42", reverseV6, null],
    ["fe80::1%eth0", "ip6.arpa.", null],
    ["192.0.2.42", zone, "192.0.2.42." + zone],
  ])("resolves PTR owner %s within %s", (name, reverseZone, expected) => {
    expect(resolveRecordsetName(name, reverseZone, "PTR")).toBe(expected);
  });

  it("resolves IPv6 PTR owners with only the URL constructor available", () => {
    const NativeURL = URL;
    vi.stubGlobal(
      "URL",
      function LegacyURL(input: string | URL, base?: string | URL) {
        return new NativeURL(input, base);
      },
    );
    try {
      expect(resolveRecordsetName("2001:db8::42", reverseV6, "PTR")).toBe(
        v6Owner,
      );
      expect(
        resolveRecordsetName("::ffff:192.0.2.42", "ip6.arpa.", "PTR"),
      ).toBe("a.2.2.0.0.0.0.c.f.f.f.f." + "0.".repeat(20) + "ip6.arpa.");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("normalizes PTR targets while supporting multiple values", () => {
    expect(
      normalizeRecordsetValues("PTR", [
        "host.Example.org",
        "other.example.org.",
        "local.",
      ]),
    ).toEqual(["host.Example.org.", "other.example.org.", "local."]);
  });

  it.each([
    "192.0.2.42",
    "192.0.2.42.",
    "2001:db8::42",
    "relative",
    ".",
    "*.example.org.",
    "host..example.org.",
    "-bad.example.org.",
    "https://example.org",
  ])("rejects a malformed PTR target: %s", (value) => {
    expect(normalizeRecordsetValues("PTR", [value])).toBeNull();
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
          {
            name: "www.example.test.",
            project_id: "project",
            type: "A",
            managed,
          },
          "project",
        ),
      ).toBe(editable);
    },
  );

  it("accepts one or more nameserver hostnames and makes them absolute", () => {
    expect(
      normalizeRecordsetValues("NS", ["ns1.example.org", "ns2.example.org."]),
    ).toEqual(["ns1.example.org.", "ns2.example.org."]);
  });

  it.each([
    "192.0.2.10",
    "192.0.2.10.",
    "2001:db8::1",
    "*",
    "ns1",
    ".",
    "https://ns1.example.org",
  ])("rejects a non-hostname NS target: %s", (value) =>
    expect(normalizeRecordsetValues("NS", [value])).toBeNull(),
  );

  it("requires a child name for delegation and protects apex NS in edit eligibility", () => {
    const delegation = {
      name: "child.Example.test.",
      project_id: "project",
      type: "NS",
    };
    expect(recordsetOwnerError(delegation.name, "NS", zone)).toBeUndefined();
    expect(recordsetOwnerError("example.test.", "NS", zone)).toMatch(
      /child name/,
    );
    expect(recordsetOwnerError("*.example.test.", "NS", zone)).toMatch(
      /wildcard/,
    );
    expect(ownsEditableRecordset(delegation, "project", zone)).toBe(true);
    expect(ownsEditableRecordset(delegation, "project")).toBe(false);
    expect(
      ownsEditableRecordset(
        { ...delegation, name: "example.test" },
        "project",
        zone,
      ),
    ).toBe(false);
  });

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
