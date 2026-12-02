import "server-only";
import type { Cell, Column } from "@/server/reports/catalogue";
import type { ModuleExporter } from "@/server/analytics/core/export";
import { indiaToday } from "@/server/analytics/periods";
import { loadComparative, loadForecast, loadHistory, trendsContext } from "@/server/analytics/modules/trends/data";
import { COMPARE_BASIS_LABEL } from "@/server/analytics/modules/trends/spec";

// v1.106.0 (D-600, D-603): CSV or Excel of Trends & Forecasts through the shared
// export gate (server/analytics/core/export.ts: Can export, 20 a minute, the
// scope re-resolved on the server, ANALYTICS_EXPORTED audit entry). The rows
// are the page's own loaders: the monthly history (12 / 24 / 36 months), the
// comparison, or the forecasts with their back-test. A month with no data is
// left empty (never 0). Replaces the Analytics Center's "Download 24 months as
// CSV" (the old /api/analytics/export?kind=monthly keeps answering).
export const trendsExporter: ModuleExporter = {
  kinds: ["monthly", "comparative", "forecast"],
  allowed: () => true, // Trends is open to everyone with Analytics (the old Trends board); each module follows the viewer's modules
  heading: "ARS CMS trends and forecasts export",
  build: async (viewer, raw, kind) => {
    const context = await trendsContext(viewer, raw);
    const today = indiaToday(context.now);
    let columns: Column[];
    let rows: Cell[][];
    let title: string;
    let periodLabel: string;
    if (kind === "comparative") {
      const data = await loadComparative(context, today);
      title = `Comparative analysis: ${COMPARE_BASIS_LABEL[context.query.basis]}`;
      periodLabel = `${data.current.from} to ${data.current.to} against ${data.previous.from} to ${data.previous.to} (India time)`;
      columns = [
        { key: "measure", label: "Measure", kind: "text" },
        { key: "now", label: "This period", kind: "number" },
        { key: "before", label: "Comparison period", kind: "number" },
        { key: "diff", label: "Change", kind: "number" },
        { key: "pct", label: "Change %", kind: "number" },
        { key: "note", label: "Note", kind: "text" },
      ];
      rows = data.rows.map((row) => [`${row.label}${row.unit === "percent" ? " (%)" : ""}`, row.now, row.before, row.change?.diff ?? null, row.unit === "percent" ? null : (row.change?.percent ?? null), row.state === "none" ? "Not enough historical data available for the comparison period" : row.state === "partial" ? "The comparison period starts before the module's first record" : row.unit === "percent" ? "Change in percentage points" : ""]);
    } else if (kind === "forecast") {
      const data = await loadForecast(context, today);
      title = `Forecasts for ${data.forecastMonth}`;
      periodLabel = `History used: complete months ${data.history.from} to ${data.history.to}; forecast month ${data.forecastMonth} (India time)`;
      columns = [
        { key: "measure", label: "Measure", kind: "text" },
        { key: "forecast", label: "Estimate", kind: "number" },
        { key: "low", label: "Likely from", kind: "number" },
        { key: "high", label: "Likely to", kind: "number" },
        { key: "confidence", label: "Confidence", kind: "text" },
        { key: "history", label: "History used", kind: "text" },
        { key: "available", label: "Complete months with data", kind: "number" },
        { key: "todate", label: "So far this month", kind: "number" },
        { key: "miss", label: "Average back-test miss %", kind: "number" },
      ];
      rows = data.rows.map((row) => [row.label, row.forecast?.value ?? null, row.forecast?.low ?? null, row.forecast?.high ?? null, row.forecast?.confidence ?? "Not enough historical data available", row.forecast ? `${row.forecast.historyFrom} to ${row.forecast.historyTo}` : "", row.monthsAvailable, row.toDate, row.averageMiss]);
    } else {
      const months = Number(context.query.months);
      const data = await loadHistory(context, months, today);
      title = `Monthly history: ${months} months`;
      periodLabel = `${data.window.from} to ${data.window.to} (India time); a month before a module's first record is empty`;
      columns = [{ key: "month", label: "Month", kind: "text" }];
      for (const item of data.series) {
        columns.push({ key: `${item.key}_c`, label: `${item.label}: created`, kind: "number" });
        if (item.completed) columns.push({ key: `${item.key}_d`, label: `${item.label}: completed`, kind: "number" });
      }
      if (data.backlog.requests) columns.push({ key: "b_r", label: "Open requests at month end", kind: "number" });
      if (data.backlog.tasks) columns.push({ key: "b_t", label: "Open tasks at month end", kind: "number" });
      rows = data.months.map((month, index) => [
        month,
        ...data.series.flatMap((item) => [item.created[index]?.value ?? null, ...(item.completed ? [item.completed[index]?.value ?? null] : [])]),
        ...(data.backlog.requests ? [data.backlog.requests[index]?.value ?? null] : []),
        ...(data.backlog.tasks ? [data.backlog.tasks[index]?.value ?? null] : []),
      ]);
    }
    return {
      title,
      columns,
      rows,
      truncated: false,
      scopeLabel: context.scope.label,
      scopeKind: context.scope.kind,
      periodLabel,
      period: { from: context.period.from, to: context.period.to },
      fileBase: `trends-${kind}`,
      auditKey: `analytics:trends:${kind}`,
      auditExtra: kind === "monthly" ? { months: context.query.months } : kind === "comparative" ? { basis: context.query.basis } : undefined,
    };
  },
};
