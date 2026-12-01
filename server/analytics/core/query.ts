// v1.101.0 (D-532; owner's brief §6 "one reusable filter engine"): the one
// reader of an Analytics address. Each module declares its parameters (a
// whitelist) in a QuerySpec; parseAnalyticsQuery validates every value the same
// way: unknown values are dropped (they never reach SQL as text), ids are whole
// and positive (0 only where it means "none"), page sizes come from a fixed
// list, text is trimmed and cut. The page, its exports and its saved views all
// read the address through the same spec, so a number, its register and its
// download always use the same filters. Pure and import-free.
export type FieldSpec =
  | { kind: "id"; param: string; aliases?: readonly string[]; allowZero?: boolean }
  | { kind: "enum"; param: string; aliases?: readonly string[]; values: readonly string[]; fallback?: string }
  | { kind: "text"; param: string; max: number }
  | { kind: "page"; param: string; max: number }
  | { kind: "size"; param: string; sizes: readonly number[]; fallback: number }
  | { kind: "dir"; param: string };

export interface QuerySpec {
  // field name in the parsed object → how it is read from the address
  fields: Record<string, FieldSpec>;
  // the period when the address names none (D-507: Tickets open on This month)
  defaultPeriod: string;
}

type Query = Record<string, string | undefined>;

const idOf = (value: string | undefined, allowZero = false): number | null => {
  if (value === undefined || !/^\d{1,12}$/.test(value)) return null;
  const n = Number(value);
  return n > 0 || (allowZero && n === 0) ? n : null;
};
const firstOf = (query: Query, spec: { param: string; aliases?: readonly string[] }) => {
  for (const name of [spec.param, ...(spec.aliases ?? [])]) if (query[name] !== undefined) return query[name];
  return undefined;
};

export function readField(query: Query, field: FieldSpec): unknown {
  switch (field.kind) {
    case "id":
      return idOf(firstOf(query, field), field.allowZero);
    case "enum": {
      const value = firstOf(query, field) ?? "";
      return field.values.includes(value) ? value : (field.fallback ?? null);
    }
    case "text":
      return (query[field.param] ?? "").trim().slice(0, field.max);
    case "page":
      return Math.max(1, Math.min(field.max, Math.floor(Number(query[field.param])) || 1));
    case "size": {
      const size = Number(query[field.param]);
      return field.sizes.includes(size) ? size : field.fallback;
    }
    case "dir":
      return query[field.param] === "desc" ? "desc" : "asc";
  }
}

export function parseAnalyticsQuery<T>(query: Query, spec: QuerySpec): T {
  const out: Record<string, unknown> = {};
  for (const [name, field] of Object.entries(spec.fields)) out[name] = readField(query, field);
  return out as T;
}

// The period part of the address (the module's default when none is named).
export function periodInput(query: Query, spec: Pick<QuerySpec, "defaultPeriod">): { key: string; from?: string; to?: string } {
  return { key: query.period || spec.defaultPeriod, from: query.from, to: query.to };
}

// The address parameters a spec knows (plus the shared scope / period / compare / tab):
// what a saved view or an export link may carry. Anything else is dropped.
export const SHARED_PARAMS = ["scope", "period", "from", "to", "compare", "tab"] as const;
export function knownParams(spec: QuerySpec): string[] {
  const names = new Set<string>(SHARED_PARAMS);
  for (const field of Object.values(spec.fields)) {
    names.add(field.param);
    if ("aliases" in field) for (const alias of field.aliases ?? []) names.add(alias);
  }
  return [...names];
}

// The address with some values changed (null / "" removes one). Keys that only
// make sense inside one list (page, search, sort) are dropped when the tab changes.
export function moduleHref(path: string, carry: Query, changes: Query = {}, listKeys: readonly string[] = ["page", "q", "sort", "dir"]): string {
  const merged: Query = { ...carry, ...changes };
  if (changes.tab !== undefined && changes.tab !== carry.tab) {
    for (const key of listKeys) if (!(key in changes)) delete merged[key];
  }
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(merged)) if (value !== undefined && value !== null && value !== "") params.set(key, value);
  const text = params.toString();
  return text ? `${path}?${text}` : path;
}
