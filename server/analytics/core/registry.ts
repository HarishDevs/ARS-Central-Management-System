// v1.101.0 (D-531, D-533; owner's Analytics redesign, Stage 2): the module
// registry of the shared Analytics foundation. Pure and import-free (the
// sidebar, the pages, the redirects and the tests read it). Each module has its
// own address, /users/analytics/<module> (and the Admin mirror
// /admin/insights/analytics/<module>), and is backed by one or more of the
// Analytics Center boards (server/analytics/center.ts BOARDS). Until a module is
// rebuilt on the shared shell (Tickets is the first, v1.101.0), its page renders
// the existing board unchanged behind the new address.
export const ANALYTICS_MODULES = [
  { key: "executive", label: "Executive", title: "Executive Intelligence", boards: ["overview"] },
  { key: "approvals", label: "Approvals", title: "Approval Analytics", boards: ["approvals"] },
  { key: "tasks", label: "Tasks", title: "Task Analytics", boards: ["tasks"] },
  { key: "information", label: "Information", title: "Information Analytics", boards: ["information"] },
  { key: "meetings", label: "Meetings", title: "Meeting Analytics", boards: ["meetings"] },
  { key: "tickets", label: "Tickets", title: "Ticket Analytics", boards: ["tickets"] },
  // Employees and Departments become one module with two tabs (?tab=employees | departments).
  { key: "people", label: "People & Departments", title: "People & Departments", boards: ["employees", "departments"] },
  { key: "sla", label: "SLA & Compliance", title: "SLA & Compliance", boards: ["sla"] },
  { key: "trends", label: "Trends & Forecasts", title: "Trends & Forecasts", boards: ["trends"] },
  { key: "quality", label: "Data Quality", title: "Data Quality", boards: ["quality"] },
] as const;

export type ModuleKey = (typeof ANALYTICS_MODULES)[number]["key"];
export type LegacyBoardKey = (typeof ANALYTICS_MODULES)[number]["boards"][number];
export const MODULE_KEYS = ANALYTICS_MODULES.map((item) => item.key) as readonly ModuleKey[];

export const isModuleKey = (value: string | undefined): value is ModuleKey => (MODULE_KEYS as readonly string[]).includes(value ?? "");
export const moduleSpec = (key: ModuleKey) => ANALYTICS_MODULES.find((item) => item.key === key)!;

export function moduleOfBoard(board: string): ModuleKey | null {
  return ANALYTICS_MODULES.find((item) => (item.boards as readonly string[]).includes(board))?.key ?? null;
}

// The board a module address shows. People: ?tab=departments shows the
// Departments board, anything else the Employees board (when allowed).
export function boardOfModule(module: ModuleKey, tab: string | undefined, allowed?: readonly string[]): LegacyBoardKey {
  if (module === "people") {
    const wanted = tab === "departments" ? "departments" : "employees";
    if (!allowed || allowed.includes(wanted)) return wanted;
    return wanted === "employees" ? "departments" : "employees";
  }
  return moduleSpec(module).boards[0];
}

// The modules a person may open, from the boards they may open (boardsFor).
export function modulesFor(boards: readonly string[]): ModuleKey[] {
  return ANALYTICS_MODULES.filter((item) => item.boards.some((board) => boards.includes(board))).map((item) => item.key);
}

export type AnalyticsBase = "/users/analytics" | "/admin/insights/analytics";
export const modulePath = (base: AnalyticsBase | string, module: ModuleKey) => `${base}/${module}`;
