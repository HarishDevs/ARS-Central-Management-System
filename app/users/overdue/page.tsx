import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/features/shell/PageHeader";
import { EmptyState } from "@/features/ui/Display";
import { requireArea } from "@/server/authorization/guards";
import { OverdueReportView } from "@/features/reports/OverdueReportView";
import { TeamOverdueView } from "@/features/reports/TeamOverdueView";
import { buildPersonReport, buildTeamReport, hasReports, mayViewReportOf } from "@/server/reports/overdue/service";

export const metadata: Metadata = { title: "Overdue report" };
export const dynamic = "force-dynamic";

// v1.100.0 (D-529, D-531): the daily overdue report in the app, as it is now:
// the same snapshot as the email and the PDF, drawn with the app's own tables
// (no frame: D-531). The in-app notice links
// here. ?for=<id> opens someone else's report only for the people the email
// copies (their reporting manager, their department's head); anyone else gets
// a plain 404 (checked on the server).
// v1.110.0 (D-641): ?scope=team (the WhatsApp team summary's button) shows
// everyone below the signed-in person in the reporting line, at every level
// (D-538), grouped by employee, only people with overdue items: the same team
// snapshot as the team PDF. Only ever the viewer's own team (no ?for= with it);
// someone with nobody reporting to them sees their own items.
function ScopeTabs({ scope }: { scope: "own" | "team" }) {
  const tab = (href: string, label: string, current: boolean) => (
    <Link href={href} className={`rounded-md px-3 py-1.5 text-label font-medium ${current ? "bg-surface-muted text-ink" : "text-ink-muted hover:text-ink"}`} aria-current={current ? "page" : undefined}>
      {label}
    </Link>
  );
  return (
    <nav aria-label="Whose overdue items" className="flex flex-wrap gap-1" data-testid="overdue-scope">
      {tab("/users/overdue", "Mine", scope === "own")}
      {tab("/users/overdue?scope=team", "My team", scope === "team")}
    </nav>
  );
}

export default async function OverdueReportPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireArea("users");
  const params = await searchParams;

  if (params.scope === "team" && !params.for) {
    const { manager, members, team } = await buildTeamReport(session.user.id);
    if (!manager) notFound();
    if (members.length > 0) {
      return (
        <>
          <PageHeader title="My team's overdue items" description="Everyone below you in the reporting line, at every level, who has something overdue, as in the daily WhatsApp team summary: approvals, tasks, project tasks, tickets and meeting items, grouped by employee.">
            {team ? (
              <a className="btn-secondary btn-compact" href="/api/overdue-report/pdf?scope=team" data-testid="overdue-team-pdf">
                Download team PDF
              </a>
            ) : null}
          </PageHeader>
          <div className="space-y-6">
            <ScopeTabs scope="team" />
            {team ? <TeamOverdueView team={team} /> : <EmptyState title="Nobody in your team has anything overdue" body={`None of the ${members.length} ${members.length === 1 ? "person" : "people"} below you in the reporting line has an overdue approval, task, project task, ticket or meeting item. No team summary is sent on a day like this.`} />}
          </div>
        </>
      );
    }
    // Nobody reports to them: their own items only (D-538).
  }

  const forId = params.for && /^\d{1,12}$/.test(params.for) ? Number(params.for) : session.user.id;
  if (!(await mayViewReportOf(session.user.id, forId))) notFound();
  const { person, snapshot } = await buildPersonReport(forId);
  if (!person) notFound();
  const own = forId === session.user.id;
  const askedTeam = params.scope === "team" && own;
  const title = own ? "My overdue items" : `Overdue report: ${person.name}`;
  const pdfHref = `/api/overdue-report/pdf${own ? "" : `?for=${forId}`}`;
  return (
    <>
      <PageHeader title={title} description="Everything overdue that is assigned to you, as in the daily overdue email: approvals waiting for your decision, tasks, project tasks, tickets and meeting items. Complete or update an item in ARS CMS and it drops out of the next report.">
        {snapshot ? (
          <a className="btn-secondary btn-compact" href={pdfHref} data-testid="overdue-pdf">
            Download PDF
          </a>
        ) : null}
      </PageHeader>
      <div className="space-y-6">
        {own && !askedTeam && (await hasReports(session.user.id)) ? <ScopeTabs scope="own" /> : null}
        {askedTeam ? (
          <p className="rounded-lg border border-line bg-surface-muted px-4 py-3 text-label" data-testid="overdue-no-team">
            Nobody reports to you, so there is no team view. These are your own overdue items.
          </p>
        ) : null}
        {snapshot ? (
          <OverdueReportView snapshot={snapshot} />
        ) : (
          <EmptyState title="Nothing is overdue" body={own ? "You have no overdue approvals, tasks, project tasks, tickets or meeting items. No report is sent on a day like this." : `${person.name} has nothing overdue now.`} />
        )}
      </div>
    </>
  );
}
