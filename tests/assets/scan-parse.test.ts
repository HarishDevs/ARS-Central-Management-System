import { describe, expect, it } from "vitest";
import { DUPLICATE_WINDOW_MS, believableScanTime, isDuplicateScan, parseScanValue, qrText } from "@/features/assets/qr/parse";
import { freeStock, stockLevel } from "@/features/assets/movements/stock";

// v1.128.0 (spec §9, module 10): what a scanned value means, duplicate-scan
// prevention, the device time check, and the stock level rule.
const TOKEN = "AbCdEfGhIjKlMnOpQrSt_-";

describe("parseScanValue", () => {
  it("reads our label URL (any host: only the token is looked up), with or without a query", () => {
    expect(parseScanValue(`https://approval.arssteels.net/users/it-assets/q/${TOKEN}`)).toEqual({ kind: "TOKEN", token: TOKEN });
    expect(parseScanValue(`http://localhost:3000/users/it-assets/q/${TOKEN}?x=1`)).toEqual({ kind: "TOKEN", token: TOKEN });
    expect(parseScanValue(`/users/it-assets/q/${TOKEN}/`)).toEqual({ kind: "TOKEN", token: TOKEN });
  });
  it("refuses a label path with a bad token", () => {
    expect(parseScanValue("https://x/users/it-assets/q/short")).toEqual({ kind: "INVALID" });
    expect(parseScanValue(`https://x/users/it-assets/q/${TOKEN}A`)).toEqual({ kind: "INVALID" });
  });
  it("reads a typed Asset ID case-insensitively", () => {
    expect(parseScanValue("  ars-lap-00012 ")).toEqual({ kind: "TAG", tag: "ARS-LAP-00012" });
    expect(parseScanValue("ARS/2026/00001")).toEqual({ kind: "TAG", tag: "ARS/2026/00001" });
  });
  it("refuses other URLs, text with spaces, empty and odd characters", () => {
    for (const value of ["https://evil.example/login", "javascript:alert(1)", "two words", "", "   ", "ARS-LAP-'1", "A"]) expect(parseScanValue(value)).toEqual({ kind: "INVALID" });
  });
  it("builds the label text from the base URL", () => {
    expect(qrText("https://approval.arssteels.net/", TOKEN)).toBe(`https://approval.arssteels.net/users/it-assets/q/${TOKEN}`);
    expect(parseScanValue(qrText("https://a.b", TOKEN))).toEqual({ kind: "TOKEN", token: TOKEN });
  });
});

describe("isDuplicateScan", () => {
  it("ignores the same value within 3 s, accepts it after, and accepts a different value at once", () => {
    const last = { value: "X", at: 1000 };
    expect(isDuplicateScan(null, "X", 1000)).toBe(false);
    expect(isDuplicateScan(last, "X", 1000 + DUPLICATE_WINDOW_MS - 1)).toBe(true);
    expect(isDuplicateScan(last, "X", 1000 + DUPLICATE_WINDOW_MS)).toBe(false);
    expect(isDuplicateScan(last, "Y", 1001)).toBe(false);
  });
});

describe("believableScanTime", () => {
  const now = new Date("2026-12-27T10:00:00Z");
  it("keeps a recent device time (an offline queue) and replaces a future, too old or broken one", () => {
    expect(believableScanTime("2026-12-27T09:00:00Z", now).toISOString()).toBe("2026-12-27T09:00:00.000Z");
    expect(believableScanTime("2026-12-27T11:00:00Z", now)).toBe(now);
    expect(believableScanTime("2026-12-01T09:00:00Z", now)).toBe(now);
    expect(believableScanTime("nonsense", now)).toBe(now);
    expect(believableScanTime(null, now)).toBe(now);
  });
});

describe("stockLevel", () => {
  it("free stock is available + received; reserved is not counted", () => {
    expect(freeStock({ available: 2, received: 1 })).toBe(3);
    expect(stockLevel({ available: 2, reserved: 5, received: 1 }, 3)).toBe("LOW");
    expect(stockLevel({ available: 3, reserved: 0, received: 1 }, 3)).toBe("OK");
    expect(stockLevel({ available: 0, reserved: 4, received: 0 }, 3)).toBe("OUT");
    expect(stockLevel({ available: 0, reserved: 0, received: 0 }, null)).toBe("NONE");
  });
});
