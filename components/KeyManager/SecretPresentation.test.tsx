import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SecretExpiration, secretExpirationValue } from "./SecretPresentation";

describe("secret expiration", () => {
  it("normalizes offsets for chronological comparisons and renders exact UTC", () => {
    const expiration = "2032-04-02T03:04:05+03:00";
    expect(secretExpirationValue(expiration)).toBe("2032-04-02T00:04:05.000Z");
    expect(secretExpirationValue("2032-04-02T00:04:05")).toBe(
      secretExpirationValue(expiration),
    );
    expect(
      renderToStaticMarkup(<SecretExpiration expiration={expiration} />),
    ).toBe(
      '<time dateTime="2032-04-02T00:04:05.000Z">2032-04-02 00:04:05 UTC</time>',
    );
  });

  it("does not present malformed expiry as a secret that never expires", () => {
    expect(secretExpirationValue(null)).toBeUndefined();
    expect(secretExpirationValue("unreported")).toBeUndefined();
    expect(renderToStaticMarkup(<SecretExpiration expiration={null} />)).toBe(
      "Never",
    );
    expect(
      renderToStaticMarkup(<SecretExpiration expiration="unreported" />),
    ).toBe("Unknown");
  });
});
