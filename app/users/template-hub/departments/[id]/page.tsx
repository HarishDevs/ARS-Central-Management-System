import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Upload } from "lucide-react";
import { ListPage } from "@/features/ui/ListPage";
import { PageHeader } from "@/features/shell/PageHeader";
import { Breadcrumbs, EmptyState, NoResults } from "@/features/ui/Display";
import { HubFilterBar, HubPager, TemplateTable, rightsFor } from "@/features/template-hub/parts";
import { hubPage } from "@/server/template-hub/context";
import { can, EMPTY_DEPARTMENT, isHubAdmin } from "@/server/template-hub/rules";
import { departmentFor, listTemplates } from "@/server/template-hub/service";
import { filterHref, parseFilter } from "@/server/template-hub/filters";

export const metadata: Metadata = { title: "Department templates" };
export const dynamic = "force-dynamic";

// v1.131.0 (Template Hub): one department's templates. Anyone who may browse
// the department (its people, its Department PCs, IT) searches, filters,
// sorts, previews and downloads; PCs (by their permissions) and IT also
// upload, edit, replace and delete. Any other department is a plain 404.
export default async function DepartmentTemplatesPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { viewer } = await hubPage();
  const { id } = await params;
  if (!/^\d{1,10}$/.test(id)) notFound();
  const departmentId = Number(id);
  const department = await departmentFor(viewer, departmentId);
  if (!department) notFound();
  const filter = { ...parseFilter(await searchParams), departmentId: null };
  const page = await listTemplates(viewer, { ...filter, departmentId });
  if (!page) notFound();
  const base = `/users/template-hub/departments/${departmentId}`;
  const canUpload = can(viewer, "upload", departmentId) && department.active;
  const uploadLink = canUpload ? (
    <Link href={`/users/template-hub/upload?department=${departmentId}`} className="btn-primary" data-testid="upload-new">
      <Upload aria-hidden="true" className="h-4 w-4" /> Upload New Template
    </Link>
  ) : undefined;
  const filtered = Boolean(filter.q || filter.type || filter.category || filter.recent);
  return (
    <ListPage
      testId="department-templates"
      header={
        <>
          <Breadcrumbs items={[isHubAdmin(viewer) ? { href: "/users/template-hub", label: "Template Hub" } : viewer.grants.length > 0 ? { href: "/users/template-hub/mine", label: "Template Hub" } : { label: "Template Hub" }, { label: department.name }]} />
          <PageHeader title={department.name} description={viewer.departmentId === departmentId && !isHubAdmin(viewer) ? "Your department's standard templates. Preview or download one, fill it in and submit it the usual way." : "This department's standard templates."} meta={`${department.total} template${department.total === 1 ? "" : "s"}`}>
            {uploadLink}
          </PageHeader>
        </>
      }
      toolbar={department.total > 0 ? <HubFilterBar action={base} filter={filter} categories={page.categories} label={`Search ${department.name} templates`} /> : undefined}
    >
      {page.total === 0 ? (
        filtered ? (
          <NoResults what="templates" query={filter.q} clearSearchHref={filterHref(base, filter, { q: null })} resetHref={base} />
        ) : (
          <EmptyState title="No templates yet" body={EMPTY_DEPARTMENT} action={uploadLink} />
        )
      ) : (
        <>
          <TemplateTable rows={page.rows} base={base} filter={filter} showDepartment={false} rightsFor={rightsFor(viewer)} categories={page.categories} />
          <HubPager page={page.page} pages={page.pages} total={page.total} hrefFor={(next) => filterHref(base, filter, { page: next })} />
        </>
      )}
    </ListPage>
  );
}
