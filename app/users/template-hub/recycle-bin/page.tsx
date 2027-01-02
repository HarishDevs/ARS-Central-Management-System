import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ListPage, cellLabel } from "@/features/ui/ListPage";
import { EmptyState } from "@/features/ui/Display";
import { BinActions } from "@/features/template-hub/BinActions";
import { FileTypeBadge, HubPager } from "@/features/template-hub/parts";
import { formatDate, formatDateTime } from "@/lib/format/date";
import { hubPage } from "@/server/template-hub/context";
import { can, canPermanentlyDelete } from "@/server/template-hub/rules";
import { listBin } from "@/server/template-hub/service";

export const metadata: Metadata = { title: "Template Recycle Bin" };
export const dynamic = "force-dynamic";

// v1.131.0 (Template Hub, D-848): deleted templates. IT and the Super Admin
// see every department's; a Department PC who may delete or restore sees
// their departments'. Restore brings one back; the Super Admin can delete
// one permanently at once; otherwise the job runner removes them after the
// retention days. Nobody else may open the page (404).
export default async function RecycleBinPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { viewer } = await hubPage();
  const page = await listBin(viewer, Number((await searchParams).page ?? 1) || 1);
  if (!page) notFound();
  const purgeAt = (deletedAt: Date) => new Date(new Date(deletedAt).getTime() + page.binDays * 86_400_000);
  return (
    <ListPage title="Recycle Bin" description={`Deleted templates stay here for ${page.binDays} days, then they are removed for good. Nobody can find, preview or download them meanwhile.`} meta={`${page.total} deleted template${page.total === 1 ? "" : "s"}`} testId="template-bin">
      {page.total === 0 ? (
        <EmptyState title="The Recycle Bin is empty" body="Deleted templates appear here until they are restored or removed." />
      ) : (
        <>
          <div className="card overflow-x-auto">
            <table className="data-table" data-testid="bin-list">
              <caption className="sr-only">Deleted templates</caption>
              <thead>
                <tr>
                  <th scope="col">Template name</th>
                  <th scope="col">Department</th>
                  <th scope="col">File type</th>
                  <th scope="col">Uploaded by</th>
                  <th scope="col">Deleted by</th>
                  <th scope="col">Deleted on</th>
                  <th scope="col">Removed for good on</th>
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {page.rows.map((template) => (
                  <tr key={template.id} data-testid="bin-row" data-template-id={template.id}>
                    <td data-card-title {...cellLabel("Template name")} className="font-medium [overflow-wrap:anywhere]">
                      {template.name}
                      <span className="block text-caption font-normal text-ink-muted">{template.fileName}</span>
                    </td>
                    <td {...cellLabel("Department")}>{template.departmentName}</td>
                    <td {...cellLabel("File type")}>
                      <FileTypeBadge ext={template.ext} />
                    </td>
                    <td {...cellLabel("Uploaded by")}>{template.uploadedByName}</td>
                    <td {...cellLabel("Deleted by")}>{template.deletedByName ?? "—"}</td>
                    <td {...cellLabel("Deleted on")} className="whitespace-nowrap">
                      {formatDateTime(template.deletedAt)}
                    </td>
                    <td {...cellLabel("Removed for good on")} className="whitespace-nowrap">
                      {template.deletedAt ? formatDate(purgeAt(template.deletedAt)) : "—"}
                    </td>
                    <td {...cellLabel("Actions")}>
                      <BinActions id={template.id} name={template.name} canRestore={can(viewer, "restore", template.departmentId)} canPurge={canPermanentlyDelete(viewer)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <HubPager page={page.page} pages={page.pages} total={page.total} hrefFor={(next) => `/users/template-hub/recycle-bin?page=${next}`} />
        </>
      )}
    </ListPage>
  );
}
