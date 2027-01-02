import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ExternalLink } from "lucide-react";
import { PageHeader } from "@/features/shell/PageHeader";
import { Breadcrumbs } from "@/features/ui/Display";
import { DetailsList } from "@/features/ui/DetailsList";
import { TemplateActions } from "@/features/template-hub/TemplateActions";
import { FileTypeBadge, actionTemplate, rightsFor } from "@/features/template-hub/parts";
import { formatSize } from "@/server/attachments/files";
import { formatDateTime } from "@/lib/format/date";
import { hubPage } from "@/server/template-hub/context";
import { isHubAdmin } from "@/server/template-hub/rules";
import { templateBytes, templateFor } from "@/server/template-hub/service";
import { docxPreview, PREVIEW_UNAVAILABLE } from "@/server/template-hub/preview";

export const metadata: Metadata = { title: "Template" };
export const dynamic = "force-dynamic";

// v1.131.0 (Template Hub, D-850, D-851): one template: its details, the
// actions the person may take, and the preview. PDF: the browser's own PDF
// viewer in a new tab (pages, zoom, full screen). Word .docx: rendered here
// as sanitised HTML on the server (never sent to an outside service). Legacy
// .doc, or a .docx that can't be read: the spec's fixed words + Download.
export default async function TemplatePage({ params }: { params: Promise<{ id: string }> }) {
  const { viewer } = await hubPage();
  const { id } = await params;
  if (!/^\d{1,10}$/.test(id)) notFound();
  const template = await templateFor(viewer, Number(id));
  if (!template) notFound();
  const rights = rightsFor(viewer)(template);
  const preview = template.ext === "docx" ? await templateBytes(template).then((bytes) => (bytes ? docxPreview(template.sha256, bytes) : null)) : null;
  const department = `/users/template-hub/departments/${template.departmentId}`;
  return (
    <>
      <Breadcrumbs items={[isHubAdmin(viewer) ? { href: "/users/template-hub", label: "Template Hub" } : { label: "Template Hub" }, { href: department, label: template.departmentName }, { label: template.name }]} />
      <PageHeader title={template.name} badge={<FileTypeBadge ext={template.ext} />} description={template.description ?? undefined}>
        <TemplateActions template={actionTemplate(template)} rights={rights} layout="page" afterDelete={department} />
      </PageHeader>
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_320px]">
        <section aria-labelledby="preview-title" className="card min-w-0 p-4 sm:p-5" data-testid="template-preview">
          <h2 id="preview-title" className="mb-3 text-section">
            Preview
          </h2>
          {template.ext === "pdf" ? (
            <div className="space-y-3" data-testid="pdf-preview">
              <p className="text-label text-ink-muted">The PDF opens in your browser&apos;s own viewer in a new tab, where you can move between pages, zoom and use full screen.</p>
              <a href={`/api/template-hub/templates/${template.id}/preview`} target="_blank" rel="noopener noreferrer" className="btn-secondary" data-testid="pdf-preview-open">
                <ExternalLink aria-hidden="true" className="h-4 w-4" /> Open the PDF preview
              </a>
            </div>
          ) : preview ? (
            <div data-testid="docx-preview">
              <p className="mb-3 text-caption text-ink-muted">A text preview made on the ARS server: pictures, headers and exact page layout are not shown. Download the file for the real document.{preview.truncated ? " This is the first part of a long document." : ""}</p>
              <div tabIndex={0} role="document" aria-label={`Preview of ${template.name}`} className="rt-content rt-view max-h-[70vh] overflow-auto rounded-md border border-line bg-surface p-4 [overflow-wrap:anywhere]" dangerouslySetInnerHTML={{ __html: preview.html }} />
            </div>
          ) : (
            <p className="rounded-md border border-line bg-surface-muted px-4 py-6 text-center text-body" data-testid="preview-unavailable">
              {PREVIEW_UNAVAILABLE}
            </p>
          )}
        </section>
        <aside className="card h-fit p-4 sm:p-5" aria-label="Template details">
          <DetailsList
            testId="template-details"
            className="sm:grid-cols-1"
            items={[
              { label: "Department", value: template.departmentName },
              { label: "Category", value: template.category },
              { label: "File", value: template.fileName },
              { label: "Type and size", value: `${template.ext === "pdf" ? "PDF" : `Word (.${template.ext})`}, ${formatSize(template.size)}` },
              { label: "Uploaded by", value: `${template.uploadedByName}, ${formatDateTime(template.uploadedAt)}` },
              { label: "Last updated", value: `${template.lastUpdatedByName}, ${formatDateTime(template.lastUpdatedAt)}` },
            ]}
          />
        </aside>
      </div>
    </>
  );
}
