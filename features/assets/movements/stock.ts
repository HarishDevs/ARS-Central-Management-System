// v1.128.0 (module 10): a category's stock level. Pure; unit-tested in
// tests/assets/stock-level.test.ts.
// Free stock = AVAILABLE + RECEIVED (received items are in the store, waiting
// for their first check); RESERVED items are spoken for and not counted.
// LOW when free stock is at or below the category's low-stock level; OUT when
// none is free; NONE when the category has no level set.
export type StockLevel = "OK" | "LOW" | "OUT" | "NONE";

export function freeStock(counts: { available: number; received: number }): number {
  return counts.available + counts.received;
}

export function stockLevel(counts: { available: number; reserved: number; received: number }, lowStockLevel: number | null): StockLevel {
  if (lowStockLevel === null || lowStockLevel === undefined) return "NONE";
  const free = freeStock(counts);
  if (free === 0) return "OUT";
  return free <= lowStockLevel ? "LOW" : "OK";
}
