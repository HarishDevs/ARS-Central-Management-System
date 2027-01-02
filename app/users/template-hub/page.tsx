import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Upload } from "lucide-react";
import { ListPage } from "@/features/ui/ListPage";
import { EmptyState, NoResults } from "@/features/ui/Display";
import { DepartmentCards, HubFilterBar, HubPager, TemplateTable, rightsFor } from "@/features/template-hub/parts";
import { hubPage } from "@/server/template-hub/context";
import { departmentsFor, isHubAdmin } from "@/server/template-hub/rules";
import { departmentsForViewer, listTemplates, totalTemplates } from "@/server/template-hub/service";
import { filterHref, parseFilter } from "@/server/template-hub/filters";

export const metadata: Metadata = { title: "Template Hub" };
export const dynamic = "force-dynamic";

// v1.131.0 (Template Hub): the landing page. IT and the Super Admin see every
// department as a card (with its active template count) and can search all
// templates; everyone else goes straight to their own department (a
// Department PC without a department of their own, to My Templates).
const BASE = "/users/template-hub";

export default async function TemplateHubPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { viewer } = await hubPage();
  const params = await searchParams;
  const filter = parseFilter(params);
  if (!isHubAdmin(viewer)) {
    const query = filterHref("", { ...filter, departmentId: null }, {}).replace(/^\?/, "");
    if (viewer.departmentId) redirect(`/users/template-hub/departments/${viewer.departmentId}${query ? `?${query}` : ""}`);
    if (viewer.grants.length > 0) redirect(`/users/template-hub/mine${query ? `?${query}` : ""}`);
    return (
      <ListPage title="Template Hub" description="Access and manage department-wise standard templates." testId="template-hub-landing">
        <EmptyState title="You aren't in a department yet" body="Templates are shared by department. Ask the IT team to set your department on your user record." />
      </ListPage>
    );
  }
  const [total, departments] = await Promise.all([totalTemplates(viewer), departmentsForViewer(viewer)]);
  const searching = Boolean(filter.q || filter.type || filter.category || filter.recent || filter.departmentId);
  const results = searching ? await listTemplates(viewer, filter) : null;
  const canUpload = departmentsFor(viewer, "upload") === null || (departmentsFor(viewer, "upload") ?? []).length > 0;
  return (
    <ListPage
      title="Template Hub"
      description="Access and manage department-wise standard templates."
      meta={`${total} template${total === 1 ? "" : "s"} in ${departments.length} department${departments.length === 1 ? "" : "s"}`}
      testId="template-hub-landing"
      action={
        canUpload ? (
          <Link href="/users/template-hub/upload" className="btn-primary" data-testid="upload-new">
            <Upload aria-hidden="true" className="h-4 w-4" /> Upload New Template
          </Link>
        ) : undefined
      }
      toolbar={<HubFilterBar action={BASE} filter={filter} categories={results?.categories ?? []} departments={departments.map(({ id, name }) => ({ id, name }))} label="Search all templates" />}
    >
      {results ? (
        results.total === 0 ? (
          <NoResults what="templates" query={filter.q} clearSearchHref={filterHref(BASE, filter, { q: null })} resetHref={BASE} />
        ) : (
          <>
            <TemplateTable rows={results.rows} base={BASE} filter={filter} showDepartment rightsFor={rightsFor(viewer)} categories={results.categories} />
            <HubPager page={results.page} pages={results.pages} total={results.total} hrefFor={(page) => filterHref(BASE, filter, { page })} />
          </>
        )
      ) : departments.length === 0 ? (
        <EmptyState title="No departments" body="Add departments in Admin → Departments first." />
      ) : (
        <>
          <h2 className="mb-3 text-section">All Departments</h2>
          <DepartmentCards departments={departments} />
        </>
      )}
    </ListPage>
  );
}
