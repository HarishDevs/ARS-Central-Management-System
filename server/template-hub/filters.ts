// v1.131.0 (Template Hub): the list filters of the address (?q=&type=&category=
// &recent=1&sort=&page=&department=). Pure; the pages and GET /api/template-hub/templates
// read them the same way. Unknown values are ignored.
import { SORTS, type HubSort } from "@/server/template-hub/rules";

export interface ParsedFilter {
  q: string | null;
  type: "pdf" | "word" | null;
  category: string | null;
  recent: boolean;
  sort: HubSort;
  page: number;
  departmentId: number | null;
}

type Params = Record<string, string | string[] | undefined> | URLSearchParams;
const read = (params: Params, key: string): string | undefined => {
  if (params instanceof URLSearchParams) return params.get(key) ?? undefined;
  const value = params[key];
  return Array.isArray(value) ? value[0] : value;
};

export function parseFilter(params: Params): ParsedFilter {
  const q = (read(params, "q") ?? "").trim().slice(0, 100) || null;
  const rawType = read(params, "type");
  const type = rawType === "pdf" || rawType === "word" ? rawType : null;
  const category = (read(params, "category") ?? "").trim().slice(0, 80) || null;
  const recent = read(params, "recent") === "1";
  const rawSort = read(params, "sort");
  const sort = (SORTS as readonly string[]).includes(rawSort ?? "") ? (rawSort as HubSort) : "updated";
  const page = Math.min(100_000, Math.max(1, Number.parseInt(read(params, "page") ?? "1", 10) || 1));
  const rawDepartment = read(params, "department");
  const departmentId = rawDepartment && /^\d{1,10}$/.test(rawDepartment) ? Number(rawDepartment) : null;
  return { q, type, category, recent, sort, page, departmentId };
}

// The address of a list with some filters changed (null removes one; page resets unless given).
export function filterHref(base: string, current: ParsedFilter, change: Partial<Record<keyof ParsedFilter, string | number | boolean | null>>): string {
  const next: Record<string, string> = {};
  const merged = { ...current, page: 1, ...change } as Record<string, unknown>;
  if (merged.q) next.q = String(merged.q);
  if (merged.type) next.type = String(merged.type);
  if (merged.category) next.category = String(merged.category);
  if (merged.recent) next.recent = "1";
  if (merged.sort && merged.sort !== "updated") next.sort = String(merged.sort);
  if (merged.departmentId) next.department = String(merged.departmentId);
  if (Number(merged.page) > 1) next.page = String(merged.page);
  const query = new URLSearchParams(next).toString();
  return query ? `${base}?${query}` : base;
}
