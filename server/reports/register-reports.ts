import "server-only";
import type { ModuleExporter } from "@/server/analytics/core/export";
import type { ModuleKey } from "@/server/analytics/core/registry";
import type { ReportDefinition, ReportResult } from "@/server/reports/catalogue";
import type { ScopeKind } from "@/server/analytics/scope";
import { approvalExporter } from "@/server/analytics/modules/approvals/export";
import { taskExporter } from "@/server/analytics/modules/tasks/export";
import { informationExporter } from "@/server/analytics/modules/information/export";
import { meetingExporter } from "@/server/analytics/modules/meetings/export";
import { peopleExporter } from "@/server/analytics/modules/people/export";
import { slaExporter } from "@/server/analytics/modules/sla/export";
import { qualityExporter } from "@/server/analytics/modules/quality/export";
import { executiveExporter } from "@/server/analytics/modules/executive/export";

// v1.108.0 (D-623; Stage 1 audit §6 "Report Centre: add report keys …, all
// backed by the same RegisterSpecs"): the registers built in v1.102–v1.106 as
// Report Centre reports. Each one CALLS the module's own exporter (the same
// loader, columns and cells as its Analytics page and its direct download), so a
// report never works a figure out a second time. What the exporter does, the
// report does: it reads the module's address through the module's spec (every
// filter, view, search and sort validated), re-resolves the scope for the person
// running it (the owner, at run time, for a schedule or a background export;
// "My team" = the whole reporting line, D-538), and reads at most
// exportRowLimit() rows (5,000; 50,000 in a background CSV / Excel export).
// The module's own gate (exporter.allowed: the person has the module; Data
// Quality: IT only) is checked before the report is offered or run
// (prepareReport). Reports stay IT and Super Admin only (canUseReports).
const EVERYONE: readonly ScopeKind[] = ["MINE", "APPROVALS", "TASKS", "TEAM", "DEPARTMENT", "ORGANISATION"];

interface RegisterReport {
  key: string;
  name: string;
  description: string;
  module: ModuleKey;
  group: string;
  exporter: ModuleExporter;
  kind: string;
  tab: string;
  scopes?: readonly ScopeKind[];
}

const REGISTERS: readonly RegisterReport[] = [
  { key: "approval_register", name: "Request register (Approval Analytics)", description: "The Request Register of Approval Analytics with its filters, view, search and sort (v1.102): one row per request.", module: "approvals", group: "Approvals", exporter: approvalExporter, kind: "register", tab: "register" },
  { key: "task_analytics_register", name: "Task register (Task Analytics)", description: "The Task Register of Task Analytics with its filters, view, search and sort (v1.102): one row per task, the bin left out.", module: "tasks", group: "Tasks", exporter: taskExporter, kind: "register", tab: "register" },
  { key: "information_item_register", name: "Information register (Information Analytics)", description: "The Information Register of Information Analytics (v1.103): one row per item with its reach and acknowledgement.", module: "information", group: "Information", exporter: informationExporter, kind: "register", tab: "register" },
  { key: "information_recipients", name: "Recipient register (Information Analytics)", description: "One row per recipient of each item: read and acknowledged or not (v1.103).", module: "information", group: "Information", exporter: informationExporter, kind: "recipients", tab: "ack" },
  { key: "information_deliveries", name: "Delivery register (Information Analytics)", description: "One row per notification sent for information: channel and outcome (v1.103).", module: "information", group: "Information", exporter: informationExporter, kind: "deliveries", tab: "delivery" },
  { key: "meeting_register", name: "Meeting register (Meeting Analytics)", description: "The Meeting Register of Meeting Analytics with its filters, view, search and sort (v1.103).", module: "meetings", group: "Meetings", exporter: meetingExporter, kind: "register", tab: "register" },
  { key: "meeting_actions", name: "Meeting action items (Meeting Analytics)", description: "The meeting action items with their responsible person, due date and state (v1.103).", module: "meetings", group: "Meetings", exporter: meetingExporter, kind: "actions", tab: "actions" },
  { key: "people_register", name: "Employee register (People & Departments)", description: "One row per person in your scope with the module counts of People & Departments (v1.105).", module: "people", group: "People", exporter: peopleExporter, kind: "register", tab: "register" },
  { key: "sla_breaches", name: "Breach register (SLA & Compliance)", description: "Every record past its due time across the modules, with severity and SLA state (v1.105).", module: "sla", group: "SLA & Compliance", exporter: slaExporter, kind: "breaches", tab: "register" },
  { key: "dq_issues", name: "Data quality issues (Data Quality)", description: "The Issue Register of Data Quality Management: one row per issue, its check, severity, status and assignee (v1.106). Whole organisation.", module: "quality", group: "Data Quality", exporter: qualityExporter, kind: "issues", tab: "issues", scopes: ["ORGANISATION"] },
  { key: "attention_register", name: "Management attention (Executive)", description: "The records that need management attention across the modules, oldest delay first (v1.104).", module: "executive", group: "Executive", exporter: executiveExporter, kind: "attention", tab: "attention" },
];

export function registerReports(): ReportDefinition[] {
  return REGISTERS.map((entry) => ({
    key: entry.key,
    name: entry.name,
    description: entry.description,
    group: entry.group,
    module: entry.module,
    scopes: entry.scopes ?? EVERYONE,
    usesPeriod: true,
    allowed: (person) => entry.exporter.allowed(person),
    run: async (scope, viewer, filter, query = {}): Promise<ReportResult> => {
      // The module reads its own address: the report's scope and period, the
      // module's filters kept in the report's query, never the screen's page.
      const raw: Record<string, string | undefined> = { ...query, scope: scope.kind, period: filter.period.key, from: filter.period.from, to: filter.period.to, tab: entry.tab, page: undefined, size: undefined, kind: undefined, format: undefined };
      const built = await entry.exporter.build(viewer, raw, entry.kind);
      return { columns: built.columns, rows: built.rows, truncated: built.truncated, scopeLabel: built.scopeLabel, periodLabel: built.periodLabel };
    },
  }));
}

export const REGISTER_REPORT_KEYS = REGISTERS.map((entry) => entry.key);

// v1.109.0 (TD-108; D-633): the Report Centre address that makes a module's
// export in the background (up to 50,000 rows), for the Export menu of every
// module. The page's own address is carried (filters, scope, period, view,
// search, sort; never its tab or page), so Generate opens with the same list.
// Ticket Analytics adds `ticket_register` for its register. Only for people
// who may use reports (IT and Super Admin, canUseReports), who still meet every
// check of the report itself when they run it.
const EXTRA_KEYS: readonly { module: ModuleKey; kind: string; key: string }[] = [{ module: "tickets", kind: "register", key: "ticket_register" }];

export function registerReportKey(module: ModuleKey, kind: string): string | null {
  return REGISTERS.find((entry) => entry.module === module && entry.kind === kind)?.key ?? EXTRA_KEYS.find((entry) => entry.module === module && entry.kind === kind)?.key ?? null;
}

export function reportCentreHref(key: string, carry: Readonly<Record<string, string | undefined>>): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(carry)) if (typeof value === "string" && value !== "" && !["tab", "page", "size", "kind", "format", "report"].includes(name)) params.set(name, value);
  params.set("report", key);
  params.set("tab", "generate");
  return `/users/analytics/reports?${params.toString()}`;
}

export function reportCentreLinks(module: ModuleKey, carry: Readonly<Record<string, string | undefined>>, mayUseReports: boolean): ((kind: string) => string | null) | undefined {
  if (!mayUseReports) return undefined;
  return (kind) => {
    const key = registerReportKey(module, kind);
    return key ? reportCentreHref(key, carry) : null;
  };
}
