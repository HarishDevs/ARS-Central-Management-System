import Link from "next/link";
import { Activity, AlertTriangle, Bot, Coins, Database, Gauge, MessagesSquare, Percent, Timer, Users } from "lucide-react";
import { KpiTile } from "@/features/analytics/kpi/KpiTile";
import { ChartFrame } from "@/features/analytics/charts/ChartFrame";
import { BarList, Heatmap, LineChart } from "@/features/analytics/Charts";
import { DataGrid, type GridRow } from "@/features/analytics/grid/DataGrid";
import { ServerRegister, type RegisterColumn } from "@/features/analytics/grid/ServerRegister";
import { Unavailable } from "@/features/analytics/states/States";
import { formatIndiaTime } from "@/server/notifications/security-messages";
import { bucketKey, bucketLabel, buckets, grainFor } from "@/server/analytics/periods";
import { compact, costEstimate, duration, groupFailures, MODE_NAME, percent, toolLabel, WEEKDAYS } from "@/server/ai/analytics";
import { loadAiTab, type AdminContext } from "@/server/analytics/modules/admin/data";
import { adoptionPercent, costTrend } from "@/server/analytics/modules/admin/rules";
import { providerName } from "@/server/analytics/modules/admin/columns";
import { thresholdState } from "@/server/analytics/modules/admin/spec";
import type { PersonRow } from "@/lib/db/repositories/ai-analytics.repository";
import { count, pct, SearchBox, type AdminLinks } from "@/features/analytics/modules/admin/parts";

// v1.107.0 (D-615..D-617; owner's brief §8): AI Analytics (D-193, was
// /admin/insights/ai; the address is unchanged) on the shared shell. AI SYSTEM
// figures only (dictionary prefix ai_), never mixed with business figures. Every
// figure the old page had is kept (questions, active users, adoption, answered,
// answer time, conversations, tokens, estimated cost in ₹, company-data use,
// chats, providers and models, top users, when people ask, why answers failed,
// the daily limit), on the shared period with comparisons. Added, from stored
// data only: department adoption, provider performance (failure rate and time per
// provider, with group sums), failure categories with their share, the token and
// cost trend (cost at today's prices) and the usage threshold indicator. A
// monthly AI budget isn't stored, so no budget threshold is shown (said so).
const STATE_TEXT = { within: "Within the limit", near: "Near the limit", reached: "Limit reached" } as const;

export async function AiTab({ context, links }: { context: AdminContext; links: AdminLinks }) {
  const period = context.period!;
  const data = await loadAiTab(context);
  const { totals: t, previous: b } = data;
  const against = context.compare === "LAST_YEAR" ? "same period last year" : "previous period";
  const finished = t.answers + t.failures;
  const cost = costEstimate(t.inputTokens, t.outputTokens, data.priceIn, data.priceOut);
  const costBefore = costEstimate(b.inputTokens, b.outputTokens, data.priceIn, data.priceOut);
  const grain = grainFor(period);
  const keys = buckets(period, grain);
  const byBucket = new Map<string, { questions: number; failures: number }>();
  for (const day of data.daily) {
    const key = bucketKey(day.day, grain);
    const entry = byBucket.get(key) ?? { questions: 0, failures: 0 };
    entry.questions += day.questions;
    entry.failures += day.failures;
    byBucket.set(key, entry);
  }
  const trend = costTrend(data.daily, keys, grain, data.priceIn, data.priceOut);
  const heat: Record<string, Record<string, number>> = {};
  for (const cell of data.weekHours) (heat[WEEKDAYS[cell.weekday]!] ??= {})[String(cell.hour).padStart(2, "0")] = cell.questions;
  const hours = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, "0"));
  const failures = groupFailures(data.failures);
  const failedTotal = failures.reduce((total, row) => total + row.count, 0);
  const state = thresholdState(data.limit.reached.personDays, data.limit.near.personDays);
  const adoption = percent(t.askers, data.enabled);

  const providerRows: GridRow[] = data.providers.map((row) => {
    const rate = percent(row.failures, row.answers + row.failures);
    const rowCost = costEstimate(row.inputTokens, row.outputTokens, data.priceIn, data.priceOut);
    return {
      key: `${row.provider}:${row.model}`,
      cells: [providerName(row.provider), row.model, count(row.answers), count(row.failures), pct(rate), duration(row.avgLatencyMs), `${compact(row.inputTokens)} / ${compact(row.outputTokens)}`, rowCost === null ? "—" : `₹${rowCost.toLocaleString("en-IN")}`],
      sort: [providerName(row.provider), row.model, row.answers, row.failures, rate, row.avgLatencyMs, row.inputTokens + row.outputTokens, rowCost],
      search: `${providerName(row.provider)} ${row.model}`,
    };
  });
  // Group by Provider: each provider's sums (performance across its models).
  const providerTotals = new Map<string, { answers: number; failures: number; latencySum: number; tokens: number }>();
  for (const row of data.providers) {
    const entry = providerTotals.get(row.provider) ?? { answers: 0, failures: 0, latencySum: 0, tokens: 0 };
    entry.answers += row.answers;
    entry.failures += row.failures;
    entry.latencySum += (row.avgLatencyMs ?? 0) * row.answers;
    entry.tokens += row.inputTokens + row.outputTokens;
    providerTotals.set(row.provider, entry);
  }
  const providerGroupRows: GridRow[] = [...providerTotals].map(([provider, entry]) => {
    const rate = percent(entry.failures, entry.answers + entry.failures);
    const avg = entry.answers ? Math.round(entry.latencySum / entry.answers) : null;
    return { key: provider, cells: [providerName(provider), count(entry.answers), count(entry.failures), pct(rate), duration(avg), compact(entry.tokens)], sort: [providerName(provider), entry.answers, entry.failures, rate, avg, entry.tokens], search: providerName(provider) };
  });
  const adoptionRows: GridRow[] = data.adoption.map((row) => {
    const share = adoptionPercent(row.askers, row.enabled);
    return { key: String(row.departmentId ?? 0), cells: [row.department, count(row.enabled), count(row.askers), pct(share), count(row.questions)], sort: [row.department, row.enabled, row.askers, share, row.questions], search: row.department };
  });
  const failureRows: GridRow[] = failures.map((row) => ({ key: row.reason, cells: [row.reason, count(row.count), pct(percent(row.count, failedTotal))], sort: [row.reason, row.count, percent(row.count, failedTotal)], search: row.reason }));
  const peopleColumns: RegisterColumn<PersonRow>[] = [
    { key: "name", label: "Person", cardTitle: true, cell: (row) => <Link href={`/admin/users/${row.userId}`} className="link font-medium">{row.name}</Link> },
    { key: "department", label: "Department", cell: (row) => row.department ?? "—" },
    { key: "questions", label: "Questions", numeric: true, cell: (row) => <span className="tabular-nums">{count(row.questions)}</span> },
    { key: "conversations", label: "Conversations", numeric: true, cell: (row) => <span className="tabular-nums">{count(row.conversations)}</span> },
    { key: "failures", label: "Failed answers", numeric: true, cell: (row) => <span className="tabular-nums">{count(row.failures)}</span> },
    { key: "tokens", label: "Tokens", numeric: true, cell: (row) => <span className="tabular-nums">{compact(row.tokens)}</span> },
    { key: "last", label: "Last used", cell: (row) => <span className="text-label text-ink-muted">{row.lastAt ? formatIndiaTime(row.lastAt) : "—"}</span> },
  ];
  // Group by Department (Top users): the register is ordered by department first.
  const peopleSort = context.query.sort ?? (context.query.group === "department" ? "department" : null);

  return (
    <div className="space-y-5">
      <p className="text-caption text-ink-muted" data-testid="ai-system-note">
        AI system figures only (how Pico Bot is used, its providers and cost), kept apart from the business figures on the other tabs. Cost is an estimate from the prices entered in AI providers.
      </p>
      <section aria-label="AI headline figures" className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="ai-kpis">
        <KpiTile metric="ai_questions" icon={MessagesSquare} tint="blue" label="Questions asked" value={compact(t.questions)} testid="kpi-ai-questions" compare={{ now: t.questions, before: b.questions, against }} />
        <KpiTile metric="ai_active_users" icon={Users} tint="blue" label="Active users" value={count(t.askers)} href="#ai-people" testid="kpi-ai-users" note={`of ${count(data.enabled)} with AI · ${pct(adoption)} adoption`} compare={{ now: t.askers, before: b.askers, against }} />
        <KpiTile metric="ai_answered_rate" icon={Percent} tint="green" label="Answered" value={pct(percent(t.answers, finished))} testid="kpi-ai-answered" note={`${count(t.answers)} answered · ${count(t.failures)} failed`} />
        <KpiTile metric="ai_avg_response" icon={Timer} tint="amber" label="Average answer time" value={duration(t.avgLatencyMs)} testid="kpi-ai-time" note={`90% within ${duration(t.p90LatencyMs)}; ${duration(b.avgLatencyMs)} in the ${against}`} />
        <KpiTile metric="ai_conversations" icon={Bot} tint="blue" label="Conversations" value={compact(t.conversations)} testid="kpi-ai-conversations" note={`${t.askers ? (t.questions / t.askers).toFixed(1) : "0"} questions per active user`} compare={{ now: t.conversations, before: b.conversations, against }} />
        <KpiTile metric="ai_tokens" icon={Activity} tint="blue" label="Tokens used" value={compact(t.inputTokens + t.outputTokens)} testid="kpi-ai-tokens" note={`${compact(t.inputTokens)} in · ${compact(t.outputTokens)} out`} compare={{ now: t.inputTokens + t.outputTokens, before: b.inputTokens + b.outputTokens, against }} />
        <KpiTile metric="ai_est_cost" icon={Coins} tint="amber" label="Estimated cost" value={cost === null ? "—" : `₹${cost.toLocaleString("en-IN")}`} testid="kpi-ai-cost" note={cost === null ? "Enter prices in AI providers" : `from the prices in AI providers; ${costBefore === null ? "—" : `₹${costBefore.toLocaleString("en-IN")}`} in the ${against}`} />
        <KpiTile metric="ai_company_data" icon={Database} tint="green" label="Answers using company data" value={pct(percent(t.withData, t.answers))} testid="kpi-ai-data" note={`${count(t.calculated)} with figures Pico Bot calculated`} />
      </section>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <LineChart
          title="Questions and failures over time"
          help={`Per ${grain}, India time.`}
          labels={keys.map((key) => bucketLabel(key, grain))}
          series={[
            { key: "questions", label: "Questions", colorVar: "--color-primary-600", marker: "circle" },
            { key: "failures", label: "Failed answers", colorVar: "--color-error-600", dash: "2 4", marker: "diamond" },
          ]}
          values={{ questions: keys.map((key) => byBucket.get(key)?.questions ?? 0), failures: keys.map((key) => byBucket.get(key)?.failures ?? 0) }}
          empty="No questions in this period."
        />
        <div className="space-y-3" data-testid="ai-cost-trend">
          <LineChart
            title={data.priceIn === null || data.priceOut === null ? "Tokens over time" : "Estimated cost over time (₹, today's prices)"}
            help={`Per ${grain}, India time.${data.priceIn === null || data.priceOut === null ? "" : " Tokens per bucket are in the table."}`}
            labels={keys.map((key) => bucketLabel(key, grain))}
            series={[data.priceIn === null || data.priceOut === null ? { key: "tokens", label: "Tokens", colorVar: "--color-primary-600", marker: "circle" } : { key: "cost", label: "Estimated cost (₹)", colorVar: "--color-warning-600", marker: "square" }]}
            values={data.priceIn === null || data.priceOut === null ? { tokens: trend.map((item) => item.tokens) } : { cost: trend.map((item) => item.cost ?? 0) }}
            empty="No tokens in this period."
          />
          {(data.priceIn === null || data.priceOut === null) && <Unavailable title="Cost trend" why="No prices are entered in AI providers, so only tokens are shown (cost is never guessed)." />}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <BarList title="Questions by chat" rows={data.modes.map((row) => ({ label: MODE_NAME[row.mode] ?? row.mode, value: row.questions, note: `${row.people} ${row.people === 1 ? "person" : "people"}` }))} empty="No questions in this period." />
        <BarList title="Data lookups used" rows={data.tools.map((row) => ({ label: toolLabel(row.tool), value: row.uses }))} empty="No answers used company data." />
        <BarList title="Why answers failed" rows={failures.map((row) => ({ label: row.reason, value: row.count }))} empty="No failed answers in this period." />
      </div>

      <ChartFrame title="Department adoption" note="Per department (today's): the people allowed AI now, how many asked at least one question in the period, and the share. Departments with nobody allowed AI are left out." testid="ai-department-adoption" state={adoptionRows.length ? { kind: "ready" } : { kind: "empty", text: "Nobody is allowed AI yet." }}>
        <DataGrid caption="Department adoption" columns={[{ label: "Department" }, { label: "Allowed AI", numeric: true }, { label: "Asked at least once", numeric: true }, { label: "Adoption", numeric: true }, { label: "Questions", numeric: true }]} rows={adoptionRows} noun="departments" minWidth="auto" />
      </ChartFrame>

      <ChartFrame title="Provider performance: providers and models" note="Each provider and model that answered: how many, how often it failed, how fast, the tokens it used and their estimated cost. Group by Provider adds each provider's sums." testid="ai-providers" state={providerRows.length ? { kind: "ready" } : { kind: "empty", text: "No answers in this period." }}>
        {context.query.group === "provider" && <DataGrid caption="By provider" columns={[{ label: "Provider" }, { label: "Answers", numeric: true }, { label: "Failed", numeric: true }, { label: "Failure rate", numeric: true }, { label: "Average time", numeric: true }, { label: "Tokens", numeric: true }]} rows={providerGroupRows} noun="providers" searchable={false} minWidth="auto" testid="ai-provider-groups" />}
        <DataGrid caption="Providers and models" columns={[{ label: "Provider" }, { label: "Model" }, { label: "Answers", numeric: true }, { label: "Failed", numeric: true }, { label: "Failure rate", numeric: true }, { label: "Average time", numeric: true }, { label: "Tokens in / out", numeric: true }, { label: "Estimated cost", numeric: true }]} rows={providerRows} noun="models" minWidth="min-w-[820px]" testid="ai-analytics-providers" />
      </ChartFrame>

      <ChartFrame title="Failure categories" note="Failed answers grouped into plain categories from the stored error text, with each category's share of the failures." testid="ai-failure-categories" state={failureRows.length ? { kind: "ready" } : { kind: "empty", text: "No failed answers in this period." }}>
        <DataGrid caption="Failure categories" columns={[{ label: "Category" }, { label: "Failed answers", numeric: true }, { label: "Share", numeric: true }]} rows={failureRows} noun="categories" searchable={false} minWidth="auto" />
      </ChartFrame>

      <section id="ai-people" className="scroll-mt-24">
        <ChartFrame title={`AI users: ${count(data.people.page.total)}`} note="Everyone who asked in the period, the most questions first (the old Top users list is the first page). Search, sort and page here; the name opens their admin page." testid="ai-analytics-people">
          <SearchBox links={links} value={context.query.q} label="Search AI users" placeholder="Name or department" id="admin-q" />
          <ServerRegister rows={data.people.rows} rowKey={(row) => String(row.userId)} page={data.people.page} columns={peopleColumns} sort={peopleSort} dir={context.query.dir} size={context.query.size} searched={Boolean(context.query.q)} href={links.self} noun="people" minWidth="min-w-[800px]" testid="admin-register" />
        </ChartFrame>
      </section>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <Heatmap title="When people ask" help="Questions by weekday and hour, India time." rows={WEEKDAYS.filter((day) => heat[day])} columns={hours} cells={heat} empty="No questions in this period." rowHeader="Day" />
        </div>
        <ChartFrame title="Usage thresholds" note="The daily question limit per person (AI providers). Near = 80% or more of the limit used on a day (the days at the limit included)." testid="ai-thresholds">
          <p className={`mb-2 inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-caption font-semibold ${state === "reached" ? "bg-danger-50 text-danger-600" : state === "near" ? "bg-warning-50 text-warning-600" : "bg-success-50 text-success-600"}`} data-testid="ai-threshold-state" data-state={state}>
            {state === "within" ? <Gauge aria-hidden="true" className="h-3.5 w-3.5" /> : <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5" />}
            {STATE_TEXT[state]}
          </p>
          <p className="text-label" data-testid="ai-limit-reached">
            <strong className="tabular-nums">{data.limit.reached.people}</strong> {data.limit.reached.people === 1 ? "person" : "people"} reached the limit of {data.limit.dailyLimit} questions, on <strong className="tabular-nums">{data.limit.reached.personDays}</strong> {data.limit.reached.personDays === 1 ? "day" : "days"}.
          </p>
          <p className="mt-1 text-label" data-testid="ai-limit-near">
            <strong className="tabular-nums">{data.limit.near.people}</strong> {data.limit.near.people === 1 ? "person" : "people"} asked {data.limit.nearAt} or more in a day, on <strong className="tabular-nums">{data.limit.near.personDays}</strong> {data.limit.near.personDays === 1 ? "day" : "days"}.
          </p>
          <div className="mt-3">
            <Unavailable title="Budget threshold" why="No monthly AI budget is stored, so cost isn't compared with one." />
          </div>
        </ChartFrame>
      </div>
    </div>
  );
}
