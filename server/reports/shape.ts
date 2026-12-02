import { parseColumnSort, sortRows } from "@/server/lists/sorting";
import type { Cell, Column, ReportResult } from "@/server/reports/catalogue";

// v1.108.0 (D-622; owner's brief §9 P2 "Column Selection: select, reorder,
// group by, sort by, aggregation"; Stage 1 audit §3 "12": "store the choice in
// query_json (cols, group, agg)"). Pure. The choice only picks, orders, groups or
// totals the report's OWN rows (the same rows the screen, the downloads, the
// background export and the schedules get); no figure is worked out again here.
//   cols  = column keys in the order wanted, dot-separated ("no.title.status")
//   group = one column key: one row per value, with the number of rows
//   agg   = count | sum | avg | min | max over the number columns chosen
//           (sum leaves percentage columns out: adding percentages is meaningless)
//   sortBy / dir = the column sort (v1.58.0, D-351), now applied to the shaped rows
export const AGGREGATES = ["count", "sum", "avg", "min", "max"] as const;
export type Aggregate = (typeof AGGREGATES)[number];
export const AGGREGATE_LABEL: Record<Aggregate, string> = { count: "Count of rows", sum: "Sum", avg: "Average", min: "Lowest", max: "Highest" };

export interface Shape {
  cols: string[] | null; // null = the report's own columns, in its own order
  group: string | null;
  agg: Aggregate | null;
}

export const COLS_PATTERN = /^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)*$/;
export const ROW_COUNT_KEY = "row_count";
const NUMERIC = new Set<Column["kind"]>(["number", "hours", "percent"]);
export const isNumeric = (column: Column) => NUMERIC.has(column.kind);

// What the address asks for, kept only where it names the report's columns.
export function readShape(query: Readonly<Record<string, string | undefined>>, columns: readonly Column[]): Shape {
  const keys = new Set(columns.map((column) => column.key));
  const asked = typeof query.cols === "string" && COLS_PATTERN.test(query.cols) ? query.cols.split(".") : [];
  const cols = [...new Set(asked.filter((key) => keys.has(key)))];
  const group = typeof query.group === "string" && keys.has(query.group) ? query.group : null;
  const agg = (AGGREGATES as readonly string[]).includes(query.agg ?? "") ? (query.agg as Aggregate) : null;
  return { cols: cols.length ? cols : null, group, agg };
}

export const shapeIsPlain = (shape: Shape) => shape.cols === null && shape.group === null && shape.agg === null;

// The address value of a shape (for links, saved reports and schedules).
export function shapeParams(shape: Shape): Record<string, string> {
  const out: Record<string, string> = {};
  if (shape.cols) out.cols = shape.cols.join(".");
  if (shape.group) out.group = shape.group;
  if (shape.agg) out.agg = shape.agg;
  return out;
}

const round1 = (value: number) => Math.round(value * 10) / 10;
const indiaDay = (iso: string) => new Date(new Date(iso).getTime() + 330 * 60_000).toISOString().slice(0, 10);

function groupValue(cell: Cell, column: Column): string {
  if (cell === null || cell === "") return "(blank)";
  if (column.kind === "datetime" && typeof cell === "string") return indiaDay(cell);
  if (column.kind === "date" && typeof cell === "string") return cell.slice(0, 10);
  return String(cell);
}

function aggregate(values: number[], agg: Exclude<Aggregate, "count">): number | null {
  if (!values.length) return null;
  if (agg === "sum") return round1(values.reduce((a, b) => a + b, 0));
  if (agg === "avg") return round1(values.reduce((a, b) => a + b, 0) / values.length);
  return agg === "min" ? Math.min(...values) : Math.max(...values);
}

export function shapeResult(result: ReportResult, shape: Shape, sort: Readonly<Record<string, string | undefined>> = {}): ReportResult {
  const indexOf = new Map(result.columns.map((column, index) => [column.key, index]));
  const chosen = (shape.cols ?? result.columns.map((column) => column.key)).map((key) => indexOf.get(key)!).filter((index) => index !== undefined);
  let columns: Column[];
  let rows: Cell[][];
  if (shape.group === null && shape.agg === null) {
    columns = chosen.map((index) => result.columns[index]!);
    rows = result.rows.map((row) => chosen.map((index) => row[index] ?? null));
  } else {
    // One row per value of the group column (or one "All rows" row with no group).
    const groupIndex = shape.group === null ? -1 : indexOf.get(shape.group)!;
    const groupColumn: Column = groupIndex < 0 ? { key: "all", label: "Rows", kind: "text" } : { ...result.columns[groupIndex]!, kind: result.columns[groupIndex]!.kind === "datetime" ? "date" : result.columns[groupIndex]!.kind };
    const agg = shape.agg ?? "count";
    const measures = agg === "count" ? [] : chosen.filter((index) => index !== groupIndex && isNumeric(result.columns[index]!) && !(agg === "sum" && result.columns[index]!.kind === "percent"));
    const groups = new Map<string, { label: Cell; rows: Cell[][] }>();
    for (const row of result.rows) {
      const key = groupIndex < 0 ? "all" : groupValue(row[groupIndex] ?? null, result.columns[groupIndex]!);
      const entry = groups.get(key) ?? { label: groupIndex < 0 ? "All rows" : key === "(blank)" ? "(blank)" : groupColumn.kind === "number" || isNumeric(groupColumn) ? Number(key) : key, rows: [] };
      entry.rows.push(row);
      groups.set(key, entry);
    }
    columns = [
      groupColumn,
      { key: ROW_COUNT_KEY, label: "Rows", kind: "number" },
      ...measures.map((index): Column => {
        const column = result.columns[index]!;
        return { key: `${agg}_${column.key}`, label: `${AGGREGATE_LABEL[agg]} of ${column.label}`, kind: column.kind };
      }),
    ];
    rows = [...groups.values()]
      .sort((a, b) => b.rows.length - a.rows.length || String(a.label).localeCompare(String(b.label)))
      .map((entry) => [
        entry.label,
        entry.rows.length,
        ...measures.map((index) => aggregate(entry.rows.map((row) => row[index]).filter((cell): cell is number => typeof cell === "number" && Number.isFinite(cell)), agg as Exclude<Aggregate, "count">)),
      ]);
  }
  const columnSort = parseColumnSort(sort, columns.map((column) => column.key));
  if (columnSort.sortBy) {
    const at = columns.findIndex((column) => column.key === columnSort.sortBy);
    rows = sortRows(rows, (row) => row[at], columnSort.dir);
  }
  return { ...result, columns, rows };
}
