import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/features/shell/PageHeader";
import { Badge, Breadcrumbs, Card, EmptyState } from "@/features/ui/Display";
import { formatDate } from "@/lib/format/date";
import { assetPage } from "@/server/assets/context";
import { listClearances } from "@/server/assets/exit";
import { peopleOptions } from "@/server/work/page-context";
import { StartExitForm } from "@/features/assets/movements/ExitForms";

export const metadata: Metadata = { title: "Exit clearance" };
export const dynamic = "force-dynamic";

// v1.128.0 (spec §8): employee exit clearance (HR and IT Assets admins).
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { actor } = await assetPage("exit_clearance");
  const params = await searchParams;
  const state = params.state === "closed" ? "CLOSED" : "OPEN";
  const [rows, people] = await Promise.all([listClearances(state), peopleOptions()]);
  return (
    <>
      <Breadcrumbs items={[{ href: "/users/it-assets", label: "IT Assets" }, { label: "Exit clearance" }]} />
      <PageHeader title="Exit clearance" description="When someone leaves, open their clearance, receive everything they hold, release their licence seats, then clear it." />
      <div className="space-y-6">
        <Card title="Start an exit clearance" id="start-exit">
          <div className="px-5 py-4">
            <StartExitForm people={people.filter((person) => person.id !== actor.id)} />
          </div>
        </Card>
        <Card
          title="Clearances"
          id="clearances"
          actions={
            <nav aria-label="Which clearances" className="flex gap-2 text-label">
              {(["OPEN", "CLOSED"] as const).map((key) => (
                <Link key={key} href={key === "OPEN" ? "/users/it-assets/exit" : "/users/it-assets/exit?state=closed"} aria-current={state === key ? "page" : undefined} className={`rounded-full border px-3 py-1 ${state === key ? "border-primary-600 bg-primary-50 text-primary-700" : "border-line text-ink-muted hover:bg-surface-muted"}`}>
                  {key === "OPEN" ? "Open" : "Closed"}
                </Link>
              ))}
            </nav>
          }
        >
          {rows.length === 0 ? (
            <div className="px-5 py-4">
              <EmptyState title={state === "OPEN" ? "No open clearances" : "No closed clearances yet"} body={state === "OPEN" ? "Start one above when someone is leaving." : "Cleared and cancelled clearances are kept here."} />
            </div>
          ) : (
            <ul className="divide-y divide-line" data-testid="exit-list">
              {rows.map((row) => (
                <li key={row.id}>
                  <Link href={`/users/it-assets/exit/${row.id}`} className="flex min-h-11 flex-wrap items-center justify-between gap-2 px-5 py-3 hover:bg-surface-muted">
                    <span className="min-w-0">
                      <span className="block font-medium">
                        {row.personName} - {row.loginId}
                      </span>
                      <span className="block text-caption text-ink-muted">
                        {[row.departmentName, row.lastWorkingDay ? `last day ${formatDate(row.lastWorkingDay)}` : null, `started ${formatDate(row.createdAt)} by ${row.startedBy}`].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                    {row.status === "OPEN" ? (
                      <Badge tone={row.held ? "warning" : "success"}>{row.held ? `${row.held} held` : "Nothing held"}</Badge>
                    ) : (
                      <Badge tone={row.status === "CLEARED" ? "success" : "neutral"}>{row.status === "CLEARED" ? "Cleared" : "Cancelled"}</Badge>
                    )}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
