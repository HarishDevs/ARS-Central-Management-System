import { describe, expect, it } from "vitest";
import { mobileDigits, mobileHref, mobileText } from "@/lib/format/mobile";

// v1.132.0 (D-860): the requester's mobile on a ticket.
describe("mobile number display", () => {
  it("groups an Indian mobile and links it", () => {
    expect(mobileText("919876543210")).toBe("+91 98765 43210");
    expect(mobileHref("919876543210")).toBe("tel:+919876543210");
  });

  it("shows other countries as + and the digits", () => {
    expect(mobileText("14155550123")).toBe("+14155550123");
    expect(mobileHref("14155550123")).toBe("tel:+14155550123");
  });

  it("accepts a number typed with + and spaces", () => {
    expect(mobileDigits("+91 98765 43210")).toBe("919876543210");
  });

  it("treats empty or malformed values as missing (no link)", () => {
    for (const value of [null, undefined, "", "   ", "12345", "91-98765-4321x", "javascript:alert(1)", "1234567890123456"]) {
      expect(mobileText(value)).toBeNull();
      expect(mobileHref(value)).toBeNull();
    }
  });
});
