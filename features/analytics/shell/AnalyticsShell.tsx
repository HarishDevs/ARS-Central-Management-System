import Link from "next/link";
import { RefreshCw } from "lucide-react";
import { ListPage } from "@/features/ui/ListPage";
import { PageHeader } from "@/features/shell/PageHeader";
import { Breadcrumbs } from "@/features/ui/Display";
import { Hint } from "@/features/ui/Hint";
import { formatIndiaTime } from "@/server/notifications/security-messages";

// v1.101.0 (D-533; owner's Analytics brief §5 A–F): the one page frame of every
// Analytics module rebuilt on the shared foundation (Tickets first). Top to
// bottom: breadcrumb (Home / Admin › Analytics › module), the module title with
// its description, the scope and period line, the actions (module switcher,
// definitions, saved views, export), the filter toolbar, the tab strip, the
// tab's content, and the "As of … · Refresh" stamp. The sidebar's Analytics
// group is the main navigation between modules. Server component: no data of
// its own; each module page passes its parts in.
export function AnalyticsShell({
  base,
  module,
  title,
  description,
  meta,
  actions,
  filters,
  tabs,
  children,
  refreshedAt,
  refreshHref,
  refreshNote,
  crumbs,
}: {
  base: string;
  module: string;
  title: string;
  description: string;
  meta: string;
  actions?: React.ReactNode;
  filters?: React.ReactNode;
  tabs?: React.ReactNode;
  children: React.ReactNode;
  refreshedAt: Date;
  refreshHref: string;
  refreshNote: string;
  // v1.107.0 (D-611): Admin Intelligence's own trail (Admin › Insights › tab); modules keep the default.
  crumbs?: { href?: string; label: string }[];
}) {
  const admin = base.startsWith("/admin");
  return (
    <ListPage
      header={
        <>
          <Breadcrumbs items={crumbs ?? [{ href: admin ? "/admin" : "/users", label: admin ? "Admin" : "Home" }, { href: `${base}/executive`, label: "Analytics" }, { label: title }]} />
          <PageHeader title={title} description={description} meta={meta}>
            {actions}
          </PageHeader>
        </>
      }
    >
      <div data-testid="analytics-shell" data-module={module} className="min-w-0">
        {filters}
        {tabs}
        {children}
        <RefreshStamp at={refreshedAt} href={refreshHref} note={refreshNote} />
      </div>
    </ListPage>
  );
}

export function RefreshStamp({ at, href, note }: { at: Date; href: string; note: string }) {
  return (
    <p className="mt-8 flex flex-wrap items-center gap-1.5 text-caption text-ink-muted" data-testid="center-refreshed">
      As of {formatIndiaTime(at)}.
      <Link href={href} className="link inline-flex items-center gap-1" data-testid="analytics-refresh">
        <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" /> Refresh
      </Link>
      <Hint text={note} align="start" />
    </p>
  );
}
