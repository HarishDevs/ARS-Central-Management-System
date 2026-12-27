// v1.128.0 (spec §15): pure helpers of the IT Assets dashboard (browser and
// server safe; tests/assets/dashboard-buckets.test.ts).

// The last `count` calendar months up to and including the month of `today`
// (YYYY-MM-DD), oldest first, as YYYY-MM.
export function lastMonths(today: string, count = 12): string[] {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7)) - 1;
  const out: string[] = [];
  for (let back = count - 1; back >= 0; back--) {
    const index = year * 12 + month - back;
    out.push(`${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`);
  }
  return out;
}

export const AGE_BUCKETS = [
  { key: "lt1", label: "Under 1 year" },
  { key: "1to2", label: "1 to 2 years" },
  { key: "2to3", label: "2 to 3 years" },
  { key: "3to5", label: "3 to 5 years" },
  { key: "5plus", label: "Over 5 years" },
  { key: "unknown", label: "Purchase date not recorded" },
] as const;
export type AgeBucket = (typeof AGE_BUCKETS)[number]["key"];

// Whole months from one YYYY-MM-DD to another (a part month is not counted).
export function monthsBetween(from: string, to: string): number {
  const months = (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + (Number(to.slice(5, 7)) - Number(from.slice(5, 7)));
  return Number(to.slice(8, 10)) < Number(from.slice(8, 10)) ? months - 1 : months;
}

// The age bucket of an asset bought on `purchaseDate`, on `today`.
export function ageBucket(purchaseDate: string | null, today: string): AgeBucket {
  if (!purchaseDate || !/^\d{4}-\d{2}-\d{2}$/.test(purchaseDate)) return "unknown";
  const months = Math.max(0, monthsBetween(purchaseDate, today));
  if (months < 12) return "lt1";
  if (months < 24) return "1to2";
  if (months < 36) return "2to3";
  if (months < 60) return "3to5";
  return "5plus";
}

// "123456.78" -> 123457 (whole rupees, for drawing a chart only; the exact
// amounts stay DECIMAL strings everywhere else).
export function rupees(value: string | null | undefined): number {
  if (!value) return 0;
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!match) return 0;
  const whole = Number(match[2]);
  const roundUp = Number((match[3] ?? "0").padEnd(2, "0").slice(0, 2)) >= 50 ? 1 : 0;
  return (match[1] ? -1 : 1) * (whole + roundUp);
}
