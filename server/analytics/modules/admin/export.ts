import "server-only";
import type { NextRequest } from "next/server";
import type { Cell, Column } from "@/server/reports/catalogue";
import type { ExportFormat } from "@/server/reports/export";
import { canExport } from "@/server/settings/features";
import { overLimit, tooManyResponse } from "@/server/security/limits";
import { apiError } from "@/lib/http/api-response";
import { logError } from "@/lib/logging/logger";
import { EXPORT_MAX_ROWS, exportResponse, type ExportFile } from "@/server/analytics/core/export";
import { overdueApprovals } from "@/lib/db/repositories/insights.repository";
import { AGE_BANDS } from "@/server/workload/summary";
import { costEstimate, percent } from "@/server/ai/analytics";
import { adminContext, loadAiTab, loadApproversTab, loadDepartmentsTab, loadRaisersTab, loadSummary, loadUtilisationTab, loadWorkloadTab, ORG_SCOPE_LABEL, summaryWindows, type AdminContext } from "@/server/analytics/modules/admin/data";
import { adoptionPercent, approvalRate, listRows } from "@/server/analytics/modules/admin/rules";
import { adminRowValue, adminSearchOf, providerName } from "@/server/analytics/modules/admin/columns";
import { isAdminTab, type AdminTab } from "@/server/analytics/modules/admin/spec";

// v1.107.0 (D-619): CSV or Excel of the Admin Intelligence tables, through ONE
// gate, the same order as the shared Analytics export (core/export.ts) but for
// the Admin area: (1) the Admin area and the tab's own page-access key
// (requireApiArea in the route file; a plain 404 otherwise); (2) a known tab and
// kind; (3) Can export; (4) 20 downloads a minute per person; (5) the tab's own
// loader with the address on screen (period, type, department, search, sort);
// (6) at most 5,000 rows; (7) an ANALYTICS_EXPORTED audit entry (the shared
// exportResponse). The old dashboard CSV (/api/admin/dashboards/<slug>) is kept
// for old links, with its own rules unchanged.
export const ADMIN_EXPORT_KINDS: Record<AdminTab, readonly { kind: string; label: string }[]> = {
  summary: [
    { kind: "overdue", label: "Overdue approvals" },
    { kind: "levels", label: "Waiting now, by level" },
    { kind: "months", label: "Requests by month" },
  ],
  utilisation: [{ kind: "table", label: "Approval types" }],
  departments: [{ kind: "table", label: "Departments" }],
  approvers: [{ kind: "table", label: "Approvers" }],
  raisers: [{ kind: "table", label: "Raisers" }],
  workload: [{ kind: "people", label: "Workload by person" }],
  ai: [
    { kind: "providers", label: "Providers and models" },
    { kind: "people", label: "AI users" },
    { kind: "departments", label: "Department adoption" },
  ],
};

const n = (key: string, label: string): Column => ({ key, label, kind: "number" });
const t = (key: string, label: string): Column => ({ key, label, kind: "text" });
const p = (key: string, label: string): Column => ({ key, label, kind: "percent" });
const h = (value: number | null) => (value === null ? null : Math.round(value * 10) / 10);
const day = (value: Date | null) => (value ? new Date(value.getTime() + 330 * 60_000).toISOString().slice(0, 16).replace("T", " ") : "");

function listAll<T>(context: AdminContext, rows: readonly T[]) {
  const { q, sort, dir } = context.query;
  return listRows(rows, { q, sort, dir, searchOf: (row) => adminSearchOf(context.tab, row), valueOf: (row, column) => adminRowValue(context.tab, row, column), page: 1, size: EXPORT_MAX_ROWS });
}

export async function buildAdminExport(tab: AdminTab, raw: Record<string, string | undefined>, kind: string): Promise<ExportFile> {
  const context = await adminContext(tab, raw);
  const period = context.period;
  const base = {
    scopeLabel: ORG_SCOPE_LABEL,
    scopeKind: "ORGANISATION",
    periodLabel: period ? `${period.from} to ${period.to} (India time)` : "Now (the period doesn't apply)",
    period: { from: period?.from ?? context.today, to: period?.to ?? context.today },
    fileBase: `admin-${tab}-${kind}`,
    auditKey: `admin:${tab}:${kind}`,
    auditExtra: { type: context.workflowId, department: context.departmentId },
  };
  const file = (title: string, columns: Column[], rows: Cell[][], total: number): ExportFile => ({ ...base, title, columns, rows: rows.slice(0, EXPORT_MAX_ROWS), truncated: total > EXPORT_MAX_ROWS });
  switch (`${tab}:${kind}`) {
    case "summary:overdue": {
      const { q, sort, dir } = context.query;
      const result = await overdueApprovals({ workflowId: context.workflowId, departmentId: context.departmentId }, { q, sort, dir, offset: 0, limit: EXPORT_MAX_ROWS });
      return { ...file("Overdue approvals (now)", [t("request", "Request"), t("title", "Title"), t("level", "Level"), t("approver", "Approver"), n("hours", "Overdue by (hours)")], result.rows.map((row) => [row.requestNo, row.title, row.level, row.approver, h(row.hoursOverdue)]), result.total), periodLabel: "Now (the period doesn't apply)" };
    }
    case "summary:levels":
    case "summary:months": {
      const { data } = await loadSummary(context);
      const windows = summaryWindows(context);
      if (kind === "levels") return { ...file("Waiting now, by level", [t("type", "Approval type"), t("level", "Level"), n("requests", "Requests")], data.openByStep.map((row) => [row.workflow, row.level, row.requests]), data.openByStep.length), periodLabel: "Now (the period doesn't apply)" };
      return { ...file("Requests by month", [t("month", "Month"), n("raised", "Raised"), n("approved", "Approved"), n("rejected", "Rejected"), n("withdrawn", "Withdrawn"), n("open", "Still open")], data.byMonth.map((row) => [row.month, row.raised, row.approved, row.rejected, row.withdrawn, row.open]), data.byMonth.length), periodLabel: windows.months ? `${windows.months.from} to ${windows.months.to} (India time)` : "The last six months" };
    }
    case "utilisation:table": {
      const list = listAll(context, (await loadUtilisationTab(context)).rows);
      return file("Approval utilisation", [t("type", "Approval type"), t("live", "Live"), n("raised", "Raised"), n("approved", "Approved"), n("rejected", "Rejected"), n("withdrawn", "Withdrawn"), n("open", "Open"), p("rate", "Approval rate %"), n("close", "Average hours to close"), t("last", "Last raised")], list.all.map((row) => [row.name, row.workflowId === null ? "Custom" : row.active && row.published ? "Yes" : "No", row.raised, row.approved, row.rejected, row.withdrawn, row.open, approvalRate(row.approved, row.rejected), h(row.avgCloseHours), day(row.lastRaisedAt)]), list.all.length);
    }
    case "departments:table": {
      const list = listAll(context, (await loadDepartmentsTab(context)).rows);
      return file("Requests raised by department", [t("department", "Department"), n("raisers", "Raisers"), n("raised", "Raised"), n("approved", "Approved"), n("rejected", "Rejected"), n("withdrawn", "Withdrawn"), n("open", "Open"), p("rate", "Approval rate %"), n("close", "Average hours to close"), t("top", "Top approval types")], list.all.map((row) => [row.name, row.raisers, row.raised, row.approved, row.rejected, row.withdrawn, row.open, approvalRate(row.approved, row.rejected), h(row.avgCloseHours), row.topTypes.map((type) => `${type.name} (${type.raised})`).join("; ")]), list.all.length);
    }
    case "approvers:table": {
      const list = listAll(context, (await loadApproversTab(context)).rows);
      return file("Approvers", [t("approver", "Approver"), t("designation", "Designation"), t("department", "Department"), n("given", "Given"), n("approved", "Approved"), n("rejected", "Rejected"), n("changes", "Changes asked"), n("not_needed", "Not needed"), n("waiting", "Waiting now"), n("overdue", "Overdue now"), n("decide", "Average hours to decide"), p("on_time", "On time %")], list.all.map((row) => [row.name, row.designation ?? "", row.department ?? "", row.assigned, row.approved, row.rejected, row.changes, row.notNeeded, row.pending, row.overdue, h(row.avgDecideHours), row.onTimePercent]), list.all.length);
    }
    case "raisers:table": {
      const list = listAll(context, (await loadRaisersTab(context)).rows);
      return file("Raisers by department", [t("department", "Department"), t("raiser", "Raiser"), n("raised", "Raised"), n("approved", "Approved"), n("rejected", "Rejected"), n("withdrawn", "Withdrawn"), n("open", "Open"), p("rate", "Approval rate %"), n("close", "Average hours to close"), t("last", "Last raised")], list.all.map((row) => [row.department, row.name, row.raised, row.approved, row.rejected, row.withdrawn, row.open, approvalRate(row.approved, row.rejected), h(row.avgCloseHours), day(row.lastRaisedAt)]), list.all.length);
    }
    case "workload:people": {
      const list = listAll(context, (await loadWorkloadTab(context)).people);
      return file("Workload by person (now)", [t("person", "Person"), t("department", "Department"), n("waiting", "Waiting"), n("overdue", "Overdue"), n("on_hold", "On hold"), ...AGE_BANDS.map((band) => n(`band_${band.key}`, band.label)), n("median", "Median wait (hours)"), n("oldest", "Oldest (hours)")], list.all.map((row) => [row.name, row.department ?? "", row.pending, row.overdue, row.onHold, ...AGE_BANDS.map((band) => row.bands[band.key]), h(row.medianHours), h(row.oldestHours)]), list.all.length);
    }
    case "ai:providers":
    case "ai:people":
    case "ai:departments": {
      const data = await loadAiTab({ ...context, query: { ...context.query, page: 1, size: EXPORT_MAX_ROWS } });
      if (kind === "providers") return file("AI providers and models", [t("provider", "Provider"), t("model", "Model"), n("answers", "Answers"), n("failed", "Failed"), p("failure_rate", "Failure rate %"), n("avg_ms", "Average time (ms)"), n("input", "Input tokens"), n("output", "Output tokens"), n("cost", "Estimated cost (INR)")], data.providers.map((row) => [providerName(row.provider), row.model, row.answers, row.failures, percent(row.failures, row.answers + row.failures), row.avgLatencyMs, row.inputTokens, row.outputTokens, costEstimate(row.inputTokens, row.outputTokens, data.priceIn, data.priceOut)]), data.providers.length);
      if (kind === "departments") return file("AI department adoption", [t("department", "Department (today)"), n("enabled", "People allowed AI"), n("askers", "Asked at least once"), p("adoption", "Adoption %"), n("questions", "Questions")], data.adoption.map((row) => [row.department, row.enabled, row.askers, adoptionPercent(row.askers, row.enabled), row.questions]), data.adoption.length);
      return file("AI users", [t("person", "Person"), t("department", "Department"), n("questions", "Questions"), n("conversations", "Conversations"), n("failed", "Failed answers"), n("tokens", "Tokens"), t("last", "Last used")], data.people.rows.map((row) => [row.name, row.department ?? "", row.questions, row.conversations, row.failures, row.tokens, day(row.lastAt)]), data.people.page.total);
    }
    default:
      throw new Error("UNKNOWN_KIND");
  }
}

export async function handleAdminExport(request: NextRequest, tab: string, session: { user: { id: number; name: string; roles: readonly string[] }; sessionId: string | number | null } | null): Promise<Response> {
  if (!session || !isAdminTab(tab)) return apiError("NOT_FOUND", "Not found.", 404);
  const raw = Object.fromEntries(request.nextUrl.searchParams) as Record<string, string | undefined>;
  const kind = ADMIN_EXPORT_KINDS[tab].find((item) => item.kind === raw.kind)?.kind;
  if (!kind) return apiError("NOT_FOUND", "Not found.", 404);
  if (!(await canExport(session.user))) return apiError("FORBIDDEN", "Downloads are limited to people with the Can export permission. Ask IT.", 403);
  if (await overLimit(`report-export:${session.user.id}`, 20)) return tooManyResponse("Too many downloads. Wait a minute and try again.");
  const format: ExportFormat = raw.format === "xlsx" ? "xlsx" : "csv";
  try {
    return await exportResponse(await buildAdminExport(tab, raw, kind), format, "ARS CMS admin intelligence export", session);
  } catch (error) {
    logError(`admin ${tab} export failed`, error);
    return apiError("SYSTEM_ERROR", "The export failed. Try again, or tell IT the reference below.", 500);
  }
}
