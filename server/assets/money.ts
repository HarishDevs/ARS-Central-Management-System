// v1.128.0 (D-779): money without floats. Amounts are whole paise in a
// bigint; rates are percent x 10,000 (40% = 400000n). Rounding is half away
// from zero, to the paisa, at the end of each calculation (never in between).
// Pure and browser-safe; unit-tested in tests/assets/money.test.ts.

export type Paise = bigint;

const MONEY_RE = /^-?\d{1,13}(\.\d{1,2})?$/;
const RATE_RE = /^\d{1,3}(\.\d{1,4})?$/;

// "1,23,456.7" -> 12345670n. Commas and spaces are allowed; more than two
// decimals, letters or an empty string are not (null).
export function parseMoney(raw: string | number | null | undefined): Paise | null {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).replace(/[,\s₹]/g, "").trim();
  if (!text || !MONEY_RE.test(text)) return null;
  const negative = text.startsWith("-");
  const [whole = "0", fraction = ""] = text.replace("-", "").split(".");
  const value = BigInt(whole) * 100n + BigInt((fraction + "00").slice(0, 2));
  return negative ? -value : value;
}

// 12345670n -> "123456.70" (the DECIMAL(15,2) text form MySQL accepts).
export function toDecimal(value: Paise): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / 100n;
  const fraction = (abs % 100n).toString().padStart(2, "0");
  return `${negative ? "-" : ""}${whole}.${fraction}`;
}

// Indian grouping for display: 1234567.5 -> "12,34,567.50".
export function formatInr(value: Paise | null): string {
  if (value === null) return "—";
  const [whole = "0", fraction = "00"] = toDecimal(value).split(".");
  const negative = whole.startsWith("-");
  const digits = negative ? whole.slice(1) : whole;
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}₹${rest ? `${rest},${last3}` : last3}.${fraction}`;
}

// "40" / "40.5" / "13.9100" -> percent x 10,000 as bigint; 0..100 only.
export function parseRate(raw: string | number | null | undefined): bigint | null {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (!RATE_RE.test(text)) return null;
  const [whole = "0", fraction = ""] = text.split(".");
  const value = BigInt(whole) * 10000n + BigInt((fraction + "0000").slice(0, 4));
  return value > 1000000n ? null : value;
}

export function rateToDecimal(rate: bigint): string {
  return `${rate / 10000n}.${(rate % 10000n).toString().padStart(4, "0")}`;
}

// Integer division rounded half away from zero.
export function divRound(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) throw new Error("division by zero");
  const negative = numerator < 0n !== denominator < 0n;
  const n = numerator < 0n ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;
  const q = (n * 2n + d) / (d * 2n);
  return negative ? -q : q;
}

export const minPaise = (a: Paise, b: Paise): Paise => (a < b ? a : b);
export const maxPaise = (a: Paise, b: Paise): Paise => (a > b ? a : b);
