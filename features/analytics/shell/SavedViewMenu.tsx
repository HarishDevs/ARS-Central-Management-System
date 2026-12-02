import { Bookmark } from "lucide-react";
import { SavedViews, SaveViewForm } from "@/features/analytics/ReportForms";
import type { AnalyticsView } from "@/lib/db/repositories/analytics-views.repository";

// v1.101.0 (D-536; owner's brief §5 B and §6.8, audit bug 11): saved views on
// every module rebuilt on the shared shell. A view stores the module's own
// filters only (the parameters its spec knows); the scope is re-checked
// whenever it is opened. Your default view opens when the module is opened
// with no filters. Views are private (D-353).
// v1.107.0 (D-613): `path` for list views (target list_…), e.g. the Admin Insights tabs.
export function SavedViewMenu({ target, views, hrefOf, query, path }: { target: string; views: AnalyticsView[]; hrefOf: (query: Record<string, string>) => string; query: Record<string, string>; path?: string }) {
  return (
    <details className="relative" data-testid="saved-view-menu">
      <summary className="btn-secondary btn-compact cursor-pointer list-none">
        <Bookmark aria-hidden="true" className="h-4 w-4" /> Saved views{views.length ? ` (${views.length})` : ""}
      </summary>
      <div className="absolute right-0 z-popover mt-1 w-[min(22rem,calc(100vw-2rem))] space-y-3 rounded-md border border-line bg-surface p-3 shadow-lg">
        {views.length ? <SavedViews views={views.map((view) => ({ id: view.id, name: view.name, href: hrefOf(view.query), mine: view.mine, shared: view.shared, isDefault: view.isDefault, ownerName: view.ownerName }))} /> : <p className="text-label text-ink-muted">No saved views yet.</p>}
        <SaveViewForm target={target} query={query} path={path} />
      </div>
    </details>
  );
}
