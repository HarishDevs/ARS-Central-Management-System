import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseAnalyticsQuery } from "@/server/analytics/core/query";
import { cleanListQuery } from "@/server/lists/views";
import { ADMIN_DICTIONARY, anyMetricOf, DICTIONARY } from "@/server/analytics/dictionary";
import { ADMIN_METRICS_V1107, AI_METRICS_V1107 } from "@/server/analytics/dictionary/admin";
import { ALL_METRICS } from "@/server/analytics/metrics";
import { ADMIN_GROUPS, ADMIN_SORTS, ADMIN_TABS, adminQuerySpec, isAdminTab, LEGACY_SORT, nearLimitQuestions, normaliseAdminAddress, thresholdState, typeFilterOf, type AdminQuery } from "@/server/analytics/modules/admin/spec";
import { adoptionPercent, approvalRate, averageOnTime, costTrend, listRows, typeStatusBucket, weightedCloseHours } from "@/server/analytics/modules/admin/rules";
import { adminRowValue, adminSearchOf } from "@/server/analytics/modules/admin/columns";

// v1.107.0 (D-610..D-619): the pure parts of Admin Intelligence & AI Analytics:
// the tabs (addresses, page keys and saved-view targets unchanged), the address
// on the shared engine (old from / to and column sorts still work), list paging /
// sort / Group by, the KPI rules kept from the old pages, the AI additions and
// the dictionary (every figure on the pages has an entry; ai_ apart from ad_).
const root = path.resolve(__dirname, "../..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");

describe("tabs: one module, the old addresses, keys and saved views", () => {
  it("seven tabs on the shell, each at its old address", () => {
    expect(ADMIN_TABS.map((tab) => [tab.key, tab.path, tab.pageKey, tab.viewTarget])).toEqual([
      ["summary", "/admin/insights", "admin.insights", "list_admin_insights"],
      ["utilisation", "/admin/insights/dashboards/utilisation", "admin.dashboards", "list_admin_dash_utilisation"],
      ["departments", "/admin/insights/dashboards/departments", "admin.dashboards", "list_admin_dash_departments"],
      ["approvers", "/admin/insights/dashboards/approvers", "admin.dashboards", "list_admin_dash_approvers"],
      ["raisers", "/admin/insights/dashboards/raisers", "admin.dashboards", "list_admin_dash_raisers"],
      ["workload", "/admin/insights/workload", "admin.workload", "list_admin_workload"],
      ["ai", "/admin/insights/ai", "admin.ai_analytics", "list_admin_ai_analytics"],
    ]);
    expect(isAdminTab("ai")).toBe(true);
    expect(isAdminTab("executive")).toBe(false);
  });
  it("defaults keep the old periods: dashboards this financial year, Summary and AI 30 days, Workload now", () => {
    expect(Object.fromEntries(ADMIN_TABS.map((tab) => [tab.key, tab.defaultPeriod]))).toEqual({ summary: "30d", utilisation: "this_fy", departments: "this_fy", approvers: "this_fy", raisers: "this_fy", workload: null, ai: "30d" });
  });
  it("the hub's tab strip lists the nine pages", () => {
    const hubs = read("server/panels/admin-hubs.ts");
    for (const label of ["Summary", "Utilisation", "Department-wise", "Approver-wise", "Raiser-wise", "Analytics", "Workload", "Reports & Alerts", "AI Analytics"]) expect(hubs).toContain(`label: "${label}"`);
  });
  it("every tab page renders the shared shell and checks the Admin area itself", () => {
    for (const file of ["app/admin/insights/(summary)/page.tsx", ...["utilisation", "departments", "approvers", "raisers"].map((slug) => `app/admin/insights/dashboards/${slug}/page.tsx`), "app/admin/insights/workload/page.tsx", "app/admin/insights/ai/page.tsx"]) {
      const source = read(file);
      expect(source, file).toContain('await requireArea("admin")');
      expect(source, file).toContain("<AdminIntelligence");
    }
    // Bulk reassignment is untouched: its page and action still check the Admin area / workload page.
    expect(read("app/admin/insights/workload/actions.ts")).toContain('getAdminActor("admin.workload")');
  });
});

describe("the address on the shared engine", () => {
  const parse = (tab: Parameters<typeof adminQuerySpec>[0], raw: Record<string, string>) => parseAnalyticsQuery<AdminQuery>(normaliseAdminAddress(tab, raw), adminQuerySpec(tab));
  it("validates every value; unknown values fall back", () => {
    expect(parse("approvers", { sort: "assigned", dir: "desc", group: "department", dept: "4", size: "50", q: "x".repeat(300) })).toMatchObject({ sort: "assigned", dir: "desc", group: "department", departmentId: 4, size: 50 });
    expect(parse("approvers", { sort: "salary; DROP", group: "provider", dept: "-3", size: "7" })).toMatchObject({ sort: null, group: null, departmentId: null, size: 25 });
    expect(parse("ai", { q: "x".repeat(300) }).q).toHaveLength(100);
  });
  it("old links: from / to alone is a custom period; old column sorts map to the new columns", () => {
    expect(normaliseAdminAddress("utilisation", { from: "2026-04-01", to: "2026-11-30", type: "3" })).toMatchObject({ period: "custom", from: "2026-04-01", to: "2026-11-30" });
    expect(normaliseAdminAddress("utilisation", { period: "90d", from: "2026-04-01", to: "2026-11-30" }).period).toBe("90d");
    expect(parse("utilisation", { sortBy: "c1", dir: "desc" })).toMatchObject({ sort: "raised", dir: "desc" });
    expect(parse("ai", { sortBy: "u_tokens" }).sort).toBe("tokens");
    expect(parse("summary", { sortBy: "overdue_3" }).sort).toBe("overdue");
    expect(parse("workload", { sortBy: "band_week" }).sort).toBe("band_week");
    for (const [tab, map] of Object.entries(LEGACY_SORT)) for (const target of Object.values(map)) expect(ADMIN_SORTS[tab as keyof typeof ADMIN_SORTS], `${tab} ${target}`).toContain(target);
  });
  it("Group by keeps the old values (saved views keep them)", () => {
    expect(ADMIN_GROUPS.utilisation.map((g) => g.key)).toEqual(["status"]);
    expect(ADMIN_GROUPS.approvers.map((g) => g.key)).toEqual(["department", "overdue"]);
    expect(ADMIN_GROUPS.workload.map((g) => g.key)).toEqual(["department", "overdue", "oldest"]);
    expect(ADMIN_GROUPS.ai.map((g) => g.key)).toEqual(["department", "provider"]);
  });
  it("the approval-type filter: -1 custom approvals, a real id, anything else ignored", () => {
    expect(typeFilterOf("-1", [3])).toBe(-1);
    expect(typeFilterOf("3", [3])).toBe(3);
    expect(typeFilterOf("4", [3])).toBeNull();
    expect(typeFilterOf("3 OR 1=1", [3])).toBeNull();
  });
  it("a saved view keeps the address as before (list views)", () => {
    expect(cleanListQuery({ period: "custom", from: "2026-04-01", to: "2026-04-30", type: "3", dept: "2", sort: "raised", dir: "desc", group: "status", page: "4" })).toEqual({ period: "custom", from: "2026-04-01", to: "2026-04-30", type: "3", dept: "2", sort: "raised", dir: "desc", group: "status" });
  });
});

describe("lists: search, sort, Group by and paging on the server", () => {
  const rows = [
    { name: "Asha", department: "Stores", pending: 3, overdue: 1 },
    { name: "Bala", department: null, pending: 9, overdue: 0 },
    { name: "Chitra", department: "Finance", pending: 3, overdue: 2 },
  ];
  const base = { q: "", sort: null, dir: "asc" as const, page: 1, size: 2, searchOf: (row: (typeof rows)[number]) => `${row.name} ${row.department ?? ""}`, valueOf: (row: (typeof rows)[number], column: string) => row[column as "pending"] };
  it("sorts stably across pages, empty last, and pages", () => {
    const first = listRows(rows, { ...base, sort: "pending", dir: "desc" });
    expect(first.rows.map((item) => item.row.name)).toEqual(["Bala", "Asha"]);
    expect(first.page).toMatchObject({ page: 1, pages: 2, total: 3 });
    expect(listRows(rows, { ...base, sort: "pending", dir: "desc", page: 2 }).rows.map((item) => item.row.name)).toEqual(["Chitra"]);
    expect(listRows(rows, { ...base, page: 99 }).page.page).toBe(2);
  });
  it("searches, and groups (group first, then the sort; No department last)", () => {
    expect(listRows(rows, { ...base, q: "fin" }).all.map((row) => row.name)).toEqual(["Chitra"]);
    const grouped = listRows(rows, { ...base, size: 10, sort: "pending", dir: "desc", groupOf: (row) => (row.department ? [row.department, 0] : ["No department", 9]) });
    expect(grouped.rows.map((item) => [item.group, item.row.name])).toEqual([["Finance", "Chitra"], ["Stores", "Asha"], ["No department", "Bala"]]);
  });
  it("each tab's columns sort by the row's own value; search covers the tab's text", () => {
    expect(adminRowValue("utilisation", { approved: 3, rejected: 1 }, "rate")).toBe(75);
    expect(adminRowValue("workload", { bands: { week: 4 } }, "band_week")).toBe(4);
    expect(adminRowValue("ai", { lastAt: "x" }, "last")).toBe("x");
    expect(adminSearchOf("approvers", { name: "Asha", designation: "Manager", department: "Stores" })).toBe("Asha Manager Stores");
    expect(adminSearchOf("departments", { name: "Stores", topTypes: [{ name: "Purchase" }] })).toBe("Stores Purchase");
  });
});

describe("rules kept from the old pages, and the AI additions", () => {
  it("approval rate, weighted average to close (never an average of averages), Status groups, the approvers' on-time average", () => {
    expect(approvalRate(3, 1)).toBe(75);
    expect(approvalRate(0, 0)).toBeNull();
    expect(weightedCloseHours([{ approved: 1, rejected: 0, avgCloseHours: 10 }, { approved: 2, rejected: 1, avgCloseHours: 2 }, { approved: 0, rejected: 0, avgCloseHours: null }])).toBe(4);
    expect(weightedCloseHours([])).toBeNull();
    expect([typeStatusBucket({ workflowId: null, active: true, published: true }), typeStatusBucket({ workflowId: 1, active: false, published: true }), typeStatusBucket({ workflowId: 1, active: true, published: false }), typeStatusBucket({ workflowId: 1, active: true, published: true })].map((bucket) => bucket[0])).toEqual(["Custom approvals", "Inactive", "Not published", "Live"]);
    expect(averageOnTime([{ onTimePercent: 100 }, { onTimePercent: 50 }, { onTimePercent: null }])).toBe(75);
    expect(averageOnTime([{ onTimePercent: null }])).toBeNull();
  });
  it("cost trend: tokens per bucket, cost at today's prices, null without prices", () => {
    const daily = [
      { day: "2026-11-30", inputTokens: 1_000_000, outputTokens: 0 },
      { day: "2026-12-01", inputTokens: 0, outputTokens: 500_000 },
      { day: "2026-12-02", inputTokens: 1_000_000, outputTokens: 500_000 },
    ];
    expect(costTrend(daily, ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"], "day", 100, 400)).toEqual([
      { key: "2026-11-30", tokens: 1_000_000, cost: 100 },
      { key: "2026-12-01", tokens: 500_000, cost: 200 },
      { key: "2026-12-02", tokens: 1_500_000, cost: 300 },
      { key: "2026-12-03", tokens: 0, cost: 0 },
    ]);
    expect(costTrend(daily, ["2026-11-30"], "week", null, 400)).toEqual([{ key: "2026-11-30", tokens: 3_000_000, cost: null }]);
  });
  it("department adoption and the usage threshold indicator", () => {
    expect(adoptionPercent(1, 3)).toBe(33.3);
    expect(adoptionPercent(0, 0)).toBeNull();
    expect(nearLimitQuestions(50)).toBe(40);
    expect(nearLimitQuestions(1)).toBe(1);
    expect([thresholdState(0, 0), thresholdState(0, 2), thresholdState(1, 3)]).toEqual(["within", "near", "reached"]);
  });
});

describe("metric dictionary (D-618)", () => {
  it("business figures are ad_, AI figures ai_, kept apart and outside the modules' list", () => {
    expect(ADMIN_METRICS_V1107.every((metric) => metric.key.startsWith("ad_"))).toBe(true);
    expect(AI_METRICS_V1107.every((metric) => metric.key.startsWith("ai_"))).toBe(true);
    expect(ADMIN_DICTIONARY.filter((metric) => metric.module === "ai").map((metric) => metric.key)).toEqual(AI_METRICS_V1107.map((metric) => metric.key));
    const moduleKeys = new Set(ALL_METRICS.map((metric) => metric.key));
    for (const metric of ADMIN_DICTIONARY) expect(moduleKeys.has(metric.key), metric.key).toBe(false);
    expect(DICTIONARY.some((metric) => metric.key.startsWith("ad_") || metric.key.startsWith("ai_"))).toBe(false);
  });
  it("every entry states its direction, time basis and drill; rates name numerator and denominator", () => {
    for (const metric of ADMIN_DICTIONARY) {
      expect(["up_good", "down_good", "neutral"], metric.key).toContain(metric.direction);
      expect(["working", "calendar", "n/a"], metric.key).toContain(metric.timeBasis);
      expect(metric.drill, metric.key).toBeTruthy();
      if (metric.unit === "percent" && metric.formula.includes("÷")) expect(metric.numerator, metric.key).toBeTruthy();
    }
    expect(anyMetricOf("ad_overdue_approvals")?.direction).toBe("down_good");
    expect(anyMetricOf("ai_answered_rate")?.direction).toBe("up_good");
    expect(anyMetricOf("raised")?.module).toBe("approvals"); // module entries unchanged
  });
  it("every metric a tab shows has an entry", () => {
    const sources = ["SummaryTab", "DashboardTabs", "WorkloadTab", "AiTab", "AdminIntelligence"].map((name) => read(`features/analytics/modules/admin/${name}.tsx`)).join("\n");
    const used = new Set([...sources.matchAll(/metric="([a-z0-9_]+)"/g), ...sources.matchAll(/: "((?:ad|ai)_[a-z0-9_]+)"/g)].map((match) => match[1]!));
    expect(used.size).toBeGreaterThan(20);
    for (const key of used) expect(anyMetricOf(key), key).toBeDefined();
  });
});
