import { OverdueReportView } from "@/features/reports/OverdueReportView";
import { MODULES } from "@/server/reports/overdue/model";
import { summaryColumns, teamIntro, teamSectionTitle, TEAM_ACTION } from "@/server/reports/overdue/render-team-pdf";
import type { TeamSnapshot } from "@/server/reports/overdue/team";

// v1.110.0 (D-641): a manager's team overdue items in the app, from the SAME
// team snapshot as the WhatsApp team PDF: the summary by employee, then one
// part per employee ("Reports to …") with their own report's sections. Only
// people with overdue items are listed. Server component.
// v1.113.0 (D-663): by default the team is the viewer's direct reports (as the
// daily report), with no "Reports To" (always the viewer); the secondary
// "Whole team" view (reach WHOLE, D-538) keeps it.
export function TeamOverdueView({ team }: { team: TeamSnapshot }) {
  const whole = team.reach === "WHOLE_TEAM";
  return (
    <div className="space-y-6" data-testid="overdue-team" data-reach={team.reach}>
      <section className="card px-5 py-4" aria-labelledby="overdue-team-summary">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="overdue-team-summary" className="font-semibold">
            Summary by employee
          </h2>
          <p className="text-label text-ink-muted">{team.generatedLabel}</p>
        </div>
        <p className="mt-1 text-label">{teamIntro(team)}</p>
        <div className="mt-3 overflow-x-auto">
          <table className="data-table" data-testid="overdue-team-table">
            <thead>
              <tr>
                {summaryColumns(team).map((column) => (
                  <th key={column} scope="col">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {team.people.map((person) => (
                <tr key={person.id} data-person={person.id}>
                  <th scope="row" className="font-medium">
                    <a href={`#overdue-person-${person.id}`} className="link">
                      {person.name}
                    </a>
                  </th>
                  {whole ? <td>{person.reportsTo ?? "-"}</td> : null}
                  {MODULES.map((mod) => (
                    <td key={mod}>{person.counts[mod]}</td>
                  ))}
                  <td className="font-semibold">{person.total}</td>
                </tr>
              ))}
              <tr>
                <th scope="row" className="font-semibold">
                  {whole ? "Total" : `Total (${team.people.length} ${team.people.length === 1 ? "person" : "people"})`}
                </th>
                {whole ? (
                  <td>
                    {team.people.length} {team.people.length === 1 ? "person" : "people"}
                  </td>
                ) : null}
                {MODULES.map((mod) => (
                  <td key={mod}>{team.totals[mod]}</td>
                ))}
                <td className="font-semibold">{team.total}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
      {team.people.map((person) => (
        <section key={person.id} id={`overdue-person-${person.id}`} className="space-y-4" aria-labelledby={`overdue-person-${person.id}-name`} data-testid="overdue-team-person">
          <div className="rounded-lg bg-surface-muted px-4 py-3">
            <h2 id={`overdue-person-${person.id}-name`} className="text-lg font-semibold">
              {person.name} ({person.total})
            </h2>
            {whole && person.reportsTo ? <p className="text-label text-ink-muted">Reports to {person.reportsTo}</p> : null}
          </div>
          <OverdueReportView snapshot={person.snapshot} sectionsOnly idPrefix={`overdue-p${person.id}`} titleOf={(module) => teamSectionTitle(module)} headingLevel={3} />
        </section>
      ))}
      <p className="rounded-lg border border-line bg-surface-muted px-4 py-3 text-label">
        <strong>Required action:</strong> {TEAM_ACTION}
      </p>
    </div>
  );
}
