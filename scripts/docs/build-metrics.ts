// Writes docs/ANALYTICS_METRIC_DICTIONARY.md from server/analytics/metrics.ts.
// Run: npx tsx scripts/docs/build-metrics.ts
import fs from "node:fs";
import { ADMIN_DICTIONARY, DICTIONARY as METRICS, DIRECTION_LABEL, TIME_BASIS_LABEL, AGE_BUCKET_SCHEMES } from "../../server/analytics/dictionary";
import { AGING_BUCKETS, APPROACHING_SHARE, SLA_LABEL } from "../../server/analytics/semantics";

const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\n/g, " ");
const lines = [
  "# Analytics metric dictionary",
  "",
  "Generated from `server/analytics/metrics.ts` by `npx tsx scripts/docs/build-metrics.ts`. Shown in the app at **Analytics → How these are worked out** (`/users/analytics/metrics`). A unit test (`tests/analytics/semantics.test.ts`) fails if a metric is missing here.",
  "",
  "## Rules that apply to every metric",
  "",
  "- **Time zone and periods.** India time throughout.",
  "  - Raised counts by submission date.",
  "  - Approved, rejected and withdrawn count by closing date.",
  "  - Decisions count by decision date.",
  "  - The comparison is the equally long period just before; for this month or last month it is the previous calendar month (the same days for this month); \"Same period last year\" compares the same dates a year earlier (v1.7.0).",
  "- **Drill-down.** A number with a list behind it opens that list (Analytics → the card or bar) with the same scope and filters, worked out by the same conditions (v1.7.0).",
  "- **Extra filters** (status now, approver, step, response time, age) narrow the requests counted by every number on the page (v1.7.0).",
  "- **Deleted requests** are never counted.",
  "- **Scope is enforced on the server** (`server/analytics/scope.ts`):",
  "  - *My requests*: requests the person raised.",
  "  - *My approvals*: tasks given to or decided by the person.",
  "  - *My team* (v1.101.0, D-538): the person and everyone below them in the reporting line, at every level, in every module; with nobody below them, their own records only.",
  "  - *My department*: requests raised in departments the person is HOD of.",
  "  - *Whole organisation*: IT team and Super Admin only.",
  "- **Pending is not overdue.**",
  "  - A task is overdue only when its step has a response time (`slaHours`) and the due time has passed.",
  "  - Due times are in working hours (working calendar, holidays) and move on by the time a request spends on hold.",
  "  - Steps without a response time are never overdue.",
  "- **Requests and tasks are counted separately.** A request can have several outstanding tasks (parallel steps), and the two are never added together. Any-one and any-N steps create only the tasks the engine needs; the rest are closed as not needed and don't count as pending.",
  `- **Approaching** means ${Math.round(APPROACHING_SHARE * 100)}% of the response time has been used. This is the platform's existing due-soon rule (F-91, D-112), not a new policy.`,
  `- **Response-time statuses:** ${Object.values(SLA_LABEL).join(", ")}. "Paused" is a task on a request that is on hold. There is no exclusion status, because the platform records no SLA exclusions.`,
  `- **Age buckets** (${AGING_BUCKETS.map((bucket) => bucket.label).join(", ")}) use elapsed calendar time. They are a display choice, not a business rule. Age since raised and time at the current step are separate measures.`,
  "- **Figures are live.** They are computed when the page or report is opened; the time is shown as \"As of …\".",
  "",
  "## Metrics",
  "",
  "Schema v2 (v1.101.0, D-539): every entry also has its module, direction (is a rise good?), time basis (working hours or calendar time), date basis, numerator and denominator (rates), drill-down register and the date its data starts (`server/analytics/dictionary/index.ts`).",
  "",
  "| Key | Module | Board | Metric | Meaning | Formula | Numerator | Denominator | Included | Left out | When | Date basis | Time basis | Direction | Unit | Source | Who sees it | Reliability | Drill-down | Since | Limits |",
  "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
  ...METRICS.map((metric) => `| \`${metric.key}\` | ${metric.modules.join(", ")} | ${cell(metric.board ?? "")} | ${cell(metric.name)} | ${cell(metric.meaning)} | ${cell(metric.formula)} | ${cell(metric.numerator ?? "—")} | ${cell(metric.denominator ?? "—")} | ${cell(metric.includes)} | ${cell(metric.excludes)} | ${metric.timing} | ${cell(metric.dateBasis)} | ${TIME_BASIS_LABEL[metric.timeBasis]} | ${DIRECTION_LABEL[metric.direction]} | ${metric.unit} | ${cell(metric.source)} | ${cell(metric.scopes)} | ${metric.reliability ?? "Reliable"} | ${metric.drill} | ${metric.since} | ${cell(metric.limits ?? "—")} |`),
  "",
  "## Age-bucket schemes (audit bug 7)",
  "",
  "| Where | Buckets | Kind | Source |",
  "|---|---|---|---|",
  ...AGE_BUCKET_SCHEMES.map((scheme) => `| ${cell(scheme.where)} | ${cell(scheme.buckets)} | ${scheme.kind} | \`${scheme.source}\` |`),
  "",
  // v1.107.0 (D-618): the Admin area's own figures, apart from the modules' (and AI apart from business).
  ...(["admin", "ai"] as const).flatMap((area) => [
    area === "admin" ? "## Admin Intelligence (Admin → Insights; prefix `ad_`)" : "## AI Analytics (AI system figures; prefix `ai_`)",
    "",
    "Shown at Admin → Insights → Analytics → How these are worked out (`/admin/insights/analytics/metrics`). IT team and Super Admin only; whole organisation.",
    "",
    "| Key | Metric | Meaning | Formula | Numerator | Denominator | Included | Left out | When | Date basis | Time basis | Direction | Unit | Source | Reliability | Drill-down | Limits |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...ADMIN_DICTIONARY.filter((metric) => metric.module === area).map((metric) => `| \`${metric.key}\` | ${cell(metric.name)} | ${cell(metric.meaning)} | ${cell(metric.formula)} | ${cell(metric.numerator ?? "—")} | ${cell(metric.denominator ?? "—")} | ${cell(metric.includes)} | ${cell(metric.excludes)} | ${metric.timing} | ${cell(metric.dateBasis)} | ${TIME_BASIS_LABEL[metric.timeBasis]} | ${DIRECTION_LABEL[metric.direction]} | ${metric.unit} | ${cell(metric.source)} | ${metric.reliability ?? "Reliable"} | ${metric.drill} | ${cell(metric.limits ?? "—")} |`),
    "",
  ]),
];
fs.writeFileSync("docs/ANALYTICS_METRIC_DICTIONARY.md", lines.join("\n"));
console.log(`wrote ${METRICS.length} metrics + ${ADMIN_DICTIONARY.length} admin / AI`);
