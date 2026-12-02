import { requireFeature } from "@/server/settings/feature-guard";
import Link from "next/link";
import { requireArea } from "@/server/authorization/guards";
import type { AnalyticsBase } from "@/features/analytics/AnalyticsScreen";
import { PageHeader } from "@/features/shell/PageHeader";
import { ALL_METRICS as METRICS, type Metric } from "@/server/analytics/metrics";
import { ADMIN_METRICS_V1107, AI_METRICS_V1107 } from "@/server/analytics/dictionary/admin";
import { AGING_BUCKETS, APPROACHING_SHARE } from "@/server/analytics/semantics";

// The metric dictionary in the app (Addendum A): what each number means.
export async function MetricsScreen({ base }: { base: AnalyticsBase }) {
  const { user } = await requireArea("users");
  // v1.72.1 (D-395): a switched-off feature says so (not a 404).
  await requireFeature("analytics", user);
  return (
    <>
      <PageHeader title="How the numbers are worked out" description="Every figure on Analytics and in reports follows these definitions. Times are India time; deleted requests are never counted.">
        <Link href={base} className="link text-label">
          ← Analytics
        </Link>
      </PageHeader>
      <section className="card mb-6 space-y-2 px-5 py-4 text-label" aria-label="Key rules">
        <h2 className="font-semibold">Key rules</h2>
        <p>
          <strong>Pending is not overdue.</strong> A task is overdue only when its step has a response time and the due time has passed. Response times are in working hours and pause while a request is on hold.
        </p>
        <p>
          <strong>Requests and tasks are counted apart.</strong> One request can have several outstanding tasks (parallel steps); the two are never added up as one number.
        </p>
        <p>
          <strong>Approaching</strong> means {Math.round(APPROACHING_SHARE * 100)}% of the response time is used (the existing due-soon rule).
        </p>
        <p>
          <strong>Age buckets</strong> ({AGING_BUCKETS.map((bucket) => bucket.label).join(", ")}) use calendar time. Age since raised and time at the current step are shown separately.
        </p>
        <p>
          <strong>Periods:</strong> raised by the submission date, approved/rejected/withdrawn by the closing date, decisions by the decision date. The comparison is the equally long period just before.
        </p>
      </section>
      <DictionaryTable metrics={METRICS} label="Metric dictionary" />
      {/* v1.107.0 (D-618): the Admin area's own figures, apart from the modules' and from each other. */}
      {base === "/admin/insights/analytics" && (
        <>
          <h2 className="mb-2 mt-8 text-heading font-semibold" id="admin-intelligence">Admin Intelligence (Admin → Insights)</h2>
          <DictionaryTable metrics={ADMIN_METRICS_V1107} label="Admin Intelligence metric dictionary" />
          <h2 className="mb-2 mt-8 text-heading font-semibold" id="ai-analytics">AI Analytics (AI system figures)</h2>
          <DictionaryTable metrics={AI_METRICS_V1107} label="AI Analytics metric dictionary" />
        </>
      )}
    </>
  );
}

function DictionaryTable({ metrics, label }: { metrics: readonly Metric[]; label: string }) {
  const METRICS = metrics;
  return (
    <div className="card table-cards overflow-x-auto" tabIndex={0} role="region" aria-label={`${label} (scrolls sideways)`}>
      <table className="data-table max-md:p-3">
        <caption className="sr-only">{label}</caption>
        <thead>
          <tr>
            <th scope="col">Metric</th>
            <th scope="col">Meaning and formula</th>
            <th scope="col">Included</th>
            <th scope="col">Left out</th>
            <th scope="col">When</th>
            <th scope="col">Board and reliability</th>
          </tr>
        </thead>
        <tbody>
          {METRICS.map((metric) => (
            <tr key={metric.key} id={metric.key}>
              <th scope="row" className="min-w-40 align-top font-semibold">
                {metric.name}
              </th>
              <td data-label="Meaning and formula" className="min-w-64 align-top text-label">
                {metric.meaning}
                <span className="mt-1 block font-mono text-caption text-ink-muted">{metric.formula}</span>
              </td>
              <td data-label="Included" className="min-w-48 align-top text-label">{metric.includes}</td>
              <td data-label="Left out" className="min-w-48 align-top text-label">{metric.excludes}</td>
              <td data-label="When" className="align-top text-label">{metric.timing === "Now" ? "Right now" : "In the period"}</td>
              <td data-label="Board and reliability" className="min-w-48 align-top text-label">
                {metric.board}
                <span className={`mt-1 block font-semibold ${metric.reliability === "Unavailable" ? "text-danger-600" : metric.reliability === "Partial" ? "text-warning-600" : "text-success-600"}`}>{metric.reliability ?? "Reliable"}</span>
                {metric.limits && <span className="mt-1 block text-caption text-ink-muted">{metric.limits}</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
