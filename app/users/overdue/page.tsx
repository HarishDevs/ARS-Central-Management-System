import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/features/shell/PageHeader";
import { EmptyState } from "@/features/ui/Display";
import { requireArea } from "@/server/authorization/guards";
import { OverdueReportView } from "@/features/reports/OverdueReportView";
import { TeamOverdueView } from "@/features/reports/TeamOverdueView";
import { buildPersonReport, buildTeamReport, hasReports, mayViewReportOf } from "@/server/reports/overdue/service";
import type { TeamReach } from "@/server/reports/overdue/team";

export const metadata: Metadata = { title: "Overdue report" };
export const dynamic = "force-dynamic";

// v1.100.0 (D-529, D-531): the daily overdue report in the app, as it is now:
// the same snapshot as the email and the PDF, drawn with the app's own tables
// (no frame: D-531). The in-app notice links
// here. ?for=<id> opens someone else's report only for the people the email
// copies (their reporting manager, their department's head); anyone else gets
// a plain 404 (checked on the server).
// v1.110.0 (D-641): ?scope=team (the WhatsApp team summary's button) shows
// the signed-in person's team, grouped by employee, only people with overdue
// items: the same team snapshot as the team PDF. Only ever the viewer's own
// team (no ?for= with it); someone with nobody reporting to them sees their
// own items.
// v1.113.0 (D-663, D-664): the team opens on the viewer's own "Team reports
// cover" setting (Admin → Users; the same as their daily team summary):
// DIRECT = their direct reports, WHOLE_TEAM = everyone below at every level
// (D-538); &team=direct / &team=whole shows the other. Access unchanged.
function ReachTabs({ reach, setting }: { reach: TeamReach; setting: TeamReach }) {
  const tab = (href: string, label: string, current: boolean) => (
    <Link href={href} className={`rounded-full border px-3 py-1 text-label ${current ? "border-primary-600 bg-primary-50 font-semibold text-primary-700" : "border-line text-ink-muted hover:bg-surface-muted"}`} aria-current={current ? "page" : undefined}>
      {label}
    </Link>
  );
  return (
    <nav aria-label="Which team" className="flex flex-wrap gap-1.5" data-testid="overdue-team-reach">
      {tab("/users/overdue?scope=team&team=direct", `Direct reports${setting === "DIRECT" ? " (your setting)" : ""}`, reach === "DIRECT")}
      {tab("/users/overdue?scope=team&team=whole", `Whole team${setting === "WHOLE_TEAM" ? " (your setting)" : ""}`, reach === "WHOLE_TEAM")}
    </nav>
  );
}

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
    const asked: TeamReach | undefined = params.team === "whole" ? "WHOLE_TEAM" : params.team === "direct" ? "DIRECT" : undefined;
    const { manager, members, team, reach } = await buildTeamReport(session.user.id, new Date(), asked);
    if (!manager) notFound();
    const setting: TeamReach = manager.teamReportScope ?? "DIRECT";
    if (members.length > 0) {
      const whole = reach === "WHOLE_TEAM";
      const daily = `Your daily WhatsApp team summary covers ${setting === "WHOLE_TEAM" ? "everyone below you, at every level" : "your direct reports"} (IT sets this on your user record).`;
      return (
        <>
          <PageHeader
            title="My team's overdue items"
            description={
              whole
                ? `Everyone below you in the reporting line, at every level, who has something overdue: approvals, requests sent back for changes, tasks, project tasks, tickets and meeting items, grouped by employee. ${daily}`
                : `Your direct reports who have something overdue: approvals, requests sent back for changes, tasks, project tasks, tickets and meeting items, grouped by employee. ${daily}`
            }
          >
            {team ? (
              <a className="btn-secondary btn-compact" href={`/api/overdue-report/pdf?scope=team&team=${whole ? "whole" : "direct"}`} data-testid="overdue-team-pdf">
                Download team PDF
              </a>
            ) : null}
          </PageHeader>
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <ScopeTabs scope="team" />
              <ReachTabs reach={reach} setting={setting} />
            </div>
            {team ? (
              <TeamOverdueView team={team} />
            ) : (
              <EmptyState
                title="Nobody in your team has anything overdue"
                body={
                  whole
                    ? `None of the ${members.length} ${members.length === 1 ? "person" : "people"} below you in the reporting line has an overdue approval, request sent back for changes, task, project task, ticket or meeting item.`
                    : `None of your ${members.length} direct ${members.length === 1 ? "report" : "reports"} has an overdue approval, request sent back for changes, task, project task, ticket or meeting item.`
                }
              />
            )}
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
      <PageHeader title={title} description="Everything overdue that is assigned to you, as in the daily overdue email: approvals waiting for your decision, your requests sent back for changes and not yet answered, tasks, project tasks, tickets and meeting items. Complete or update an item in ARS CMS and it drops out of the next report.">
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
          <EmptyState title="Nothing is overdue" body={own ? "You have no overdue approvals, unanswered requests sent back for changes, tasks, project tasks, tickets or meeting items. No report is sent on a day like this." : `${person.name} has nothing overdue now.`} />
        )}
      </div>
    </>
  );
}
