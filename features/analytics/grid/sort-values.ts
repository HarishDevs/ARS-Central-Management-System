import { isValidElement } from "react";

// v1.58.0 (D-351) → v1.101.0 (D-533): the value a table cell sorts by, in a
// plain module (no "use client"), so a server page can turn its rows into
// DataGrid rows (gridRows) and the browser tables sort the same way.
export function textOf(node: React.ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement(node)) return textOf((node.props as { children?: React.ReactNode }).children);
  return "";
}

export function sortValueOf(node: React.ReactNode): string | number | null {
  const text = textOf(node).trim();
  if (!text || text === "—" || text === "-" || text === "·") return null;
  const hours = /^(-?[\d,]+(?:\.\d+)?)\s*(h|hours?|days?|min)\b/i.exec(text);
  if (hours) {
    const value = Number(hours[1]!.replace(/,/g, ""));
    const unit = hours[2]!.toLowerCase();
    return unit.startsWith("d") ? value * 24 : unit === "min" ? value / 60 : value;
  }
  const number = /^[₹\s]*(-?[\d,]+(?:\.\d+)?)\s*(%|\/\s*5)?$/.exec(text);
  if (number) return Number(number[1]!.replace(/,/g, ""));
  return text.toLowerCase();
}

export function compareCells(a: string | number | null, b: string | number | null): number {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), "en-IN", { numeric: true, sensitivity: "base" });
}


// Plain rows (cells only) → DataGrid rows: each cell sorts by its own number or text.
export function gridRows(rows: readonly React.ReactNode[][], keyOf: (row: React.ReactNode[], index: number) => string = (row, index) => `${index}:${textOf(row[0])}`): { key: string; cells: React.ReactNode[]; sort: (string | number | null)[]; search: string }[] {
  return rows.map((row, index) => ({ key: keyOf(row, index), cells: row, sort: row.map(sortValueOf), search: row.map(textOf).join(" ") }));
}
