import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Upload } from "lucide-react";
import { ListPage } from "@/features/ui/ListPage";
import { Badge, NoResults } from "@/features/ui/Display";
import { DepartmentCards, HubFilterBar, HubPager, TemplateTable, rightsFor } from "@/features/template-hub/parts";
import { hubPage } from "@/server/template-hub/context";
import { can } from "@/server/template-hub/rules";
import { departmentsForViewer, listTemplates } from "@/server/template-hub/service";
import { filterHref, parseFilter } from "@/server/template-hub/filters";

export const metadata: Metadata = { title: "My Templates" };
export const dynamic = "force-dynamic";

// v1.131.0 (Template Hub): a Department PC's departments (the ones they look
// after), with what they may do in each and a search across them. Only for
// people with at least one active Department PC row.
const BASE = "/users/template-hub/mine";

export default async function MyTemplatesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { viewer } = await hubPage();
  if (viewer.grants.length === 0) notFound();
  const filter = parseFilter(await searchParams);
  const pcDepartments = new Set(viewer.grants.map((grant) => grant.departmentId));
  const departments = (await departmentsForViewer(viewer)).filter((department) => pcDepartments.has(department.id));
  if (filter.departmentId && !pcDepartments.has(filter.departmentId)) notFound();
  const searching = Boolean(filter.q || filter.type || filter.category || filter.recent || filter.departmentId);
  const results = searching ? await listTemplates(viewer, filter.departmentId ? filter : { ...filter, departmentId: null }) : null;
  // The search covers every department the person may browse (their own department too).
  const rows = results?.rows ?? [];
  const uploadable = viewer.grants.some((grant) => grant.canUpload);
  return (
    <ListPage
      title="My Templates"
      description="The departments whose templates you look after as Department PC."
      testId="my-templates"
      action={
        uploadable ? (
          <Link href="/users/template-hub/upload" className="btn-primary" data-testid="upload-new">
            <Upload aria-hidden="true" className="h-4 w-4" /> Upload New Template
          </Link>
        ) : undefined
      }
      toolbar={<HubFilterBar action={BASE} filter={filter} categories={results?.categories ?? []} departments={departments.map(({ id, name }) => ({ id, name }))} label="Search templates" />}
    >
      {results ? (
        rows.length === 0 ? (
          <NoResults what="templates" query={filter.q} clearSearchHref={filterHref(BASE, filter, { q: null })} resetHref={BASE} />
        ) : (
          <>
            <TemplateTable rows={rows} base={BASE} filter={filter} showDepartment rightsFor={rightsFor(viewer)} categories={results.categories} />
            <HubPager page={results.page} pages={results.pages} total={results.total} hrefFor={(page) => filterHref(BASE, filter, { page })} />
          </>
        )
      ) : (
        <>
          <DepartmentCards departments={departments} />
          <ul className="mt-4 space-y-1 text-label text-ink-muted" data-testid="my-pc-rights">
            {departments.map((department) => (
              <li key={department.id}>
                {department.name}:{" "}
                {(["upload", "replace", "delete", "restore"] as const)
                  .filter((action) => can(viewer, action, department.id))
                  .map((action) => (
                    <Badge key={action} className="mr-1">
                      {action[0]!.toUpperCase() + action.slice(1)}
                    </Badge>
                  ))}
              </li>
            ))}
          </ul>
        </>
      )}
    </ListPage>
  );
}
