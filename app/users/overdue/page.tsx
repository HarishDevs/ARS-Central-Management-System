import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageHeader } from "@/features/shell/PageHeader";
import { EmptyState } from "@/features/ui/Display";
import { requireArea } from "@/server/authorization/guards";
import { buildPersonReport, LOGO_PATH, mayViewReportOf, renderReport } from "@/server/reports/overdue/service";

export const metadata: Metadata = { title: "Overdue report" };
export const dynamic = "force-dynamic";

// v1.100.0 (D-529): the daily overdue report in the app, as it is now: the
// same snapshot and the same layout as the email. The in-app notice links
// here. ?for=<id> opens someone else's report only for the people the email
// copies (their reporting manager, their department's head); anyone else gets
// a plain 404 (checked on the server).
export default async function OverdueReportPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireArea("users");
  const params = await searchParams;
  const forId = params.for && /^\d{1,12}$/.test(params.for) ? Number(params.for) : session.user.id;
  if (!(await mayViewReportOf(session.user.id, forId))) notFound();
  const { person, snapshot } = await buildPersonReport(forId);
  if (!person) notFound();
  const own = forId === session.user.id;
  const title = own ? "My overdue items" : `Overdue report: ${person.name}`;
  const pdfHref = `/api/overdue-report/pdf${own ? "" : `?for=${forId}`}`;
  const rendered = snapshot ? await renderReport(snapshot, false, LOGO_PATH) : null;
  return (
    <>
      <PageHeader title={title} description="Everything overdue that is assigned to you, as in the daily overdue email: approvals waiting for your decision, tasks, project tasks, tickets and meeting items. Complete or update an item in ARS CMS and it drops out of the next report.">
        {snapshot ? (
          <a className="btn-secondary btn-compact" href={pdfHref} data-testid="overdue-pdf">
            Download PDF
          </a>
        ) : null}
      </PageHeader>
      {rendered ? (
        <iframe
          title={title}
          data-testid="overdue-report"
          srcDoc={rendered.html}
          sandbox="allow-popups allow-popups-to-escape-sandbox"
          className="h-[80vh] w-full rounded-lg border border-line bg-white"
        />
      ) : (
        <EmptyState title="Nothing is overdue" body={own ? "You have no overdue approvals, tasks, project tasks, tickets or meeting items. No report is sent on a day like this." : `${person.name} has nothing overdue now.`} />
      )}
    </>
  );
}
