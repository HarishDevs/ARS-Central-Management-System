import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { RowDataPacket } from "mysql2/promise";
import { PageHeader } from "@/features/shell/PageHeader";
import { Breadcrumbs } from "@/features/ui/Display";
import { UploadForm } from "@/features/template-hub/UploadForm";
import { getDbPool } from "@/lib/db/client";
import { hubPage } from "@/server/template-hub/context";
import { departmentsFor } from "@/server/template-hub/rules";
import { hubLimits } from "@/server/template-hub/service";

export const metadata: Metadata = { title: "Upload a template" };
export const dynamic = "force-dynamic";

// v1.131.0 (Template Hub): upload a new template. IT and the Super Admin
// choose any active department; a Department PC only those they may upload
// to (one of them: fixed). Nobody else may open the page (404).
export default async function UploadTemplatePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { viewer } = await hubPage();
  const allowed = departmentsFor(viewer, "upload");
  if (allowed && allowed.length === 0) notFound();
  const [rows] = await getDbPool().query<RowDataPacket[]>(`SELECT id, name FROM departments WHERE active = TRUE${allowed ? " AND id IN (?)" : ""} ORDER BY name`, allowed ? [allowed] : []);
  const departments = rows.map((row) => ({ id: Number(row.id), name: String(row.name) }));
  if (departments.length === 0) notFound();
  const [categoryRows] = await getDbPool().query<RowDataPacket[]>(`SELECT DISTINCT category FROM department_templates WHERE deleted_at IS NULL AND category IS NOT NULL${allowed ? " AND department_id IN (?)" : ""} ORDER BY category LIMIT 200`, allowed ? [allowed] : []);
  const requested = Number((await searchParams).department);
  const fixed = departments.some((department) => department.id === requested) ? requested : null;
  const { maxBytes } = await hubLimits();
  return (
    <>
      <Breadcrumbs items={[{ href: "/users/template-hub", label: "Template Hub" }, { label: "Upload a template" }]} />
      <PageHeader title="Upload a template" description="Word (.doc, .docx) or PDF only. People in the department can preview and download it as soon as it is uploaded." />
      <UploadForm departments={departments} fixedDepartmentId={fixed} categories={categoryRows.map((row) => String(row.category))} maxMb={Math.round(maxBytes / (1024 * 1024))} />
    </>
  );
}
