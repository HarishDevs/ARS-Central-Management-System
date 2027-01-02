import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ListPage, cellLabel } from "@/features/ui/ListPage";
import { Badge, EmptyState } from "@/features/ui/Display";
import { formatDateTime } from "@/lib/format/date";
import { hubPage } from "@/server/template-hub/context";
import { ACTIVITY_ACTIONS, ACTIVITY_LABEL, type ActivityAction } from "@/server/template-hub/rules";
import { departmentsForViewer, listActivity } from "@/server/template-hub/service";

export const metadata: Metadata = { title: "Template activity" };
export const dynamic = "force-dynamic";

// v1.131.0 (Template Hub): who uploaded, replaced, edited, deleted, restored
// and downloaded which template, newest first. IT and the Super Admin: every
// department; a Department PC: their departments; anyone else: 404.
const TONE: Partial<Record<ActivityAction, "success" | "warning" | "danger" | "info">> = { UPLOAD: "success", REPLACE: "info", DELETE: "warning", PERMANENT_DELETE: "danger", RESTORE: "success" };

export default async function TemplateActivityPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { viewer } = await hubPage();
  const params = await searchParams;
  const action = (ACTIVITY_ACTIONS as readonly string[]).includes(params.action ?? "") ? (params.action as ActivityAction) : null;
  const departmentId = /^\d{1,10}$/.test(params.department ?? "") ? Number(params.department) : null;
  const page = await listActivity(viewer, { action, departmentId, page: Number(params.page ?? 1) || 1 });
  if (!page) notFound();
  const pcDepartments = viewer.role === "PC" ? new Set(viewer.grants.map((grant) => grant.departmentId)) : null;
  const departments = (await departmentsForViewer(viewer)).filter((department) => !pcDepartments || pcDepartments.has(department.id));
  const href = (next: number) => `/users/template-hub/activity?${new URLSearchParams({ ...(action ? { action } : {}), ...(departmentId ? { department: String(departmentId) } : {}), page: String(next) })}`;
  return (
    <ListPage
      title="Template activity"
      description="Uploads, replaced files, edits, deletions, restores and downloads, newest first."
      meta={`${page.total} entr${page.total === 1 ? "y" : "ies"}`}
      testId="template-activity"
      toolbar={
        <form action="/users/template-hub/activity" className="mb-4 flex flex-wrap items-end gap-2" data-testid="activity-filters">
          <label className="text-label">
            <span className="field-label">What</span>
            <select name="action" defaultValue={action ?? ""} className="field-input">
              <option value="">Everything</option>
              {ACTIVITY_ACTIONS.map((value) => (
                <option key={value} value={value}>
                  {ACTIVITY_LABEL[value]}
                </option>
              ))}
            </select>
          </label>
          <label className="text-label">
            <span className="field-label">Department</span>
            <select name="department" defaultValue={departmentId ?? ""} className="field-input">
              <option value="">All departments</option>
              {departments.map((department) => (
                <option key={department.id} value={department.id}>
                  {department.name}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="btn-secondary">
            Show
          </button>
        </form>
      }
    >
      {page.total === 0 ? (
        <EmptyState title="No activity yet" body="Uploads, downloads and changes appear here." />
      ) : (
        <>
          <div className="card overflow-x-auto">
            <table className="data-table" data-testid="activity-list">
              <caption className="sr-only">Template activity</caption>
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">What</th>
                  <th scope="col">Template</th>
                  <th scope="col">Department</th>
                  <th scope="col">By</th>
                  <th scope="col">Details</th>
                </tr>
              </thead>
              <tbody>
                {page.rows.map((row) => (
                  <tr key={row.id} data-testid="activity-row" data-action={row.action}>
                    <td {...cellLabel("When")} className="whitespace-nowrap">
                      {formatDateTime(row.at)}
                    </td>
                    <td {...cellLabel("What")}>
                      <Badge tone={TONE[row.action] ?? "neutral"}>{ACTIVITY_LABEL[row.action]}</Badge>
                    </td>
                    <td data-card-title {...cellLabel("Template")} className="[overflow-wrap:anywhere]">
                      {row.templateId && row.action !== "PERMANENT_DELETE" ? (
                        <Link href={`/users/template-hub/templates/${row.templateId}`} className="link">
                          {row.templateName}
                        </Link>
                      ) : (
                        row.templateName
                      )}
                    </td>
                    <td {...cellLabel("Department")}>{row.departmentName}</td>
                    <td {...cellLabel("By")}>{row.actorName ?? "System"}</td>
                    <td {...cellLabel("Details")} className="max-w-[24rem] text-label text-ink-muted [overflow-wrap:anywhere]">
                      {row.details ?? "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <nav aria-label="Pages" className="mt-4 flex items-center justify-between text-label">
            {page.page > 1 ? (
              <Link href={href(page.page - 1)} className="link" rel="prev">
                ← Newer
              </Link>
            ) : (
              <span />
            )}
            <span className="text-ink-muted">
              Page {page.page} of {page.pages}
            </span>
            {page.page < page.pages ? (
              <Link href={href(page.page + 1)} className="link" rel="next">
                Older →
              </Link>
            ) : (
              <span />
            )}
          </nav>
        </>
      )}
    </ListPage>
  );
}
