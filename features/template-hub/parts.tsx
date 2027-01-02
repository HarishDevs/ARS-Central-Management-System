import Link from "next/link";
import { Building2, FileText, FileType2 } from "lucide-react";
import { Badge } from "@/features/ui/Display";
import { cellLabel } from "@/features/ui/ListPage";
import { SortTh } from "@/features/ui/SortTh";
import { formatDate, formatDateTime } from "@/lib/format/date";
import { TemplateActions, type ActionRights } from "@/features/template-hub/TemplateActions";
import { formatSize } from "@/server/attachments/files";
import { filterHref, type ParsedFilter } from "@/server/template-hub/filters";
import { can, SORT_LABEL, type HubSort, type HubSubject } from "@/server/template-hub/rules";
import type { HubTemplate } from "@/server/template-hub/service";

// v1.131.0 (Template Hub): the pieces its pages share (server-rendered).
export function FileTypeBadge({ ext }: { ext: string }) {
  return ext === "pdf" ? (
    <Badge tone="danger" icon={<FileType2 aria-hidden="true" className="h-3.5 w-3.5" />}>
      PDF
    </Badge>
  ) : (
    <Badge tone="info" icon={<FileText aria-hidden="true" className="h-3.5 w-3.5" />}>
      Word
    </Badge>
  );
}

export const actionTemplate = (template: HubTemplate) => ({
  id: template.id,
  name: template.name,
  description: template.description,
  category: template.category,
  fileName: template.fileName,
  size: template.size,
  typeLabel: template.ext === "pdf" ? "PDF" : `Word (.${template.ext})`,
  lastUpdated: formatDateTime(template.lastUpdatedAt),
});

// The search + filter bar (a plain GET form: works without JavaScript).
export function HubFilterBar({ action, filter, categories, departments, label = "Search templates" }: { action: string; filter: ParsedFilter; categories: string[]; departments?: { id: number; name: string }[]; label?: string }) {
  return (
    <form action={action} method="get" className="mb-4 flex flex-wrap items-end gap-2" role="search" aria-label={label} data-testid="hub-filters">
      <label className="min-w-[14rem] flex-1 text-label">
        <span className="field-label">Search</span>
        <input type="search" name="q" defaultValue={filter.q ?? ""} maxLength={100} className="field-input" placeholder="Name, description, category or file name" data-testid="hub-search" />
      </label>
      {departments && (
        <label className="text-label">
          <span className="field-label">Department</span>
          <select name="department" defaultValue={filter.departmentId ?? ""} className="field-input" data-testid="hub-filter-department">
            <option value="">All departments</option>
            {departments.map((department) => (
              <option key={department.id} value={department.id}>
                {department.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="text-label">
        <span className="field-label">File type</span>
        <select name="type" defaultValue={filter.type ?? ""} className="field-input" data-testid="hub-filter-type">
          <option value="">Word and PDF</option>
          <option value="word">Word</option>
          <option value="pdf">PDF</option>
        </select>
      </label>
      {categories.length > 0 && (
        <label className="text-label">
          <span className="field-label">Category</span>
          <select name="category" defaultValue={filter.category ?? ""} className="field-input" data-testid="hub-filter-category">
            <option value="">Any category</option>
            {categories.map((category) => (
              <option key={category} value={category}>
                {category}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="text-label">
        <span className="field-label">Sort</span>
        <select name="sort" defaultValue={filter.sort} className="field-input" data-testid="hub-sort">
          {(Object.keys(SORT_LABEL) as HubSort[]).map((sort) => (
            <option key={sort} value={sort}>
              {SORT_LABEL[sort]}
            </option>
          ))}
        </select>
      </label>
      <label className="flex h-input items-center gap-2 text-label">
        <input type="checkbox" name="recent" value="1" defaultChecked={filter.recent} className="h-5 w-5" data-testid="hub-filter-recent" /> Updated in the last 30 days
      </label>
      <button type="submit" className="btn-secondary" data-testid="hub-search-submit">
        Search
      </button>
    </form>
  );
}

export function TemplateTable({ rows, base, filter, showDepartment, rightsFor, categories }: { rows: HubTemplate[]; base: string; filter: ParsedFilter; showDepartment: boolean; rightsFor: (template: HubTemplate) => ActionRights; categories: string[] }) {
  const sortHref = (column: "name" | "updated") => filterHref(base, filter, { sort: column === "name" ? (filter.sort === "name" ? "name_desc" : "name") : filter.sort === "updated" ? "uploaded" : "updated" });
  const nameDir = filter.sort === "name_desc" ? "desc" : "asc";
  return (
    <div className="card overflow-x-auto">
      <table className="data-table" data-testid="template-list">
        <caption className="sr-only">Templates</caption>
        <thead>
          <tr>
            <SortTh label="Template name" column="name" sortBy={filter.sort === "name" || filter.sort === "name_desc" ? "name" : null} dir={nameDir} href={sortHref("name")} />
            {showDepartment && <th scope="col">Department</th>}
            <th scope="col">Description</th>
            <th scope="col">Category</th>
            <th scope="col">File type</th>
            <th scope="col" className="text-right">
              File size
            </th>
            <th scope="col">Uploaded by</th>
            <SortTh label="Last updated" column="updated" sortBy={filter.sort === "updated" ? "updated" : null} dir="desc" href={sortHref("updated")} />
            <th scope="col">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((template) => (
            <tr key={template.id} data-testid="template-row" data-template-id={template.id}>
              <td data-card-title {...cellLabel("Template name")}>
                <Link href={`/users/template-hub/templates/${template.id}`} className="link font-medium [overflow-wrap:anywhere]">
                  {template.name}
                </Link>
                <span className="block text-caption text-ink-muted [overflow-wrap:anywhere]">{template.fileName}</span>
              </td>
              {showDepartment && <td {...cellLabel("Department")}>{template.departmentName}</td>}
              <td {...cellLabel("Description")} className="max-w-[22rem] [overflow-wrap:anywhere]">
                {template.description ? <span className="line-clamp-2">{template.description}</span> : <span className="text-ink-faint">—</span>}
              </td>
              <td {...cellLabel("Category")}>{template.category ?? <span className="text-ink-faint">—</span>}</td>
              <td {...cellLabel("File type")}>
                <FileTypeBadge ext={template.ext} />
              </td>
              <td {...cellLabel("File size")} className="whitespace-nowrap text-right tabular-nums">
                {formatSize(template.size)}
              </td>
              <td {...cellLabel("Uploaded by")}>{template.uploadedByName}</td>
              <td {...cellLabel("Last updated")} className="whitespace-nowrap">
                {formatDate(template.lastUpdatedAt)}
              </td>
              <td {...cellLabel("Actions")}>
                <TemplateActions template={actionTemplate(template)} rights={rightsFor(template)} categories={categories} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function HubPager({ page, pages, total, hrefFor }: { page: number; pages: number; total: number; hrefFor: (page: number) => string }) {
  return (
    <nav aria-label="Pages" className="mt-4 flex flex-wrap items-center justify-between gap-3 text-label" data-testid="hub-pager">
      {page > 1 ? (
        <Link href={hrefFor(page - 1)} className="link" rel="prev">
          ← Previous
        </Link>
      ) : (
        <span />
      )}
      <span className="text-ink-muted">
        {total} template{total === 1 ? "" : "s"} · page {page} of {pages}
      </span>
      {page < pages ? (
        <Link href={hrefFor(page + 1)} className="link" rel="next">
          Next →
        </Link>
      ) : (
        <span />
      )}
    </nav>
  );
}

export function DepartmentCards({ departments }: { departments: { id: number; name: string; total: number; active: boolean }[] }) {
  return (
    <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" data-testid="department-cards">
      {departments.map((department) => (
        <li key={department.id} className="card flex items-center gap-3 p-4" data-testid="department-card" data-department-id={department.id}>
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary-50 text-primary-600">
            <Building2 aria-hidden="true" className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="font-semibold [overflow-wrap:anywhere]">
              {department.name} {!department.active && <Badge>Inactive</Badge>}
            </p>
            <p className="text-label text-ink-muted" data-testid="department-count">
              {department.total} active template{department.total === 1 ? "" : "s"}
            </p>
          </div>
          <Link href={`/users/template-hub/departments/${department.id}`} className="btn-secondary btn-compact shrink-0" aria-label={`View templates of ${department.name}`}>
            View Templates
          </Link>
        </li>
      ))}
    </ul>
  );
}

// The rights a person has on one template (the table's and the page's actions).
export function rightsFor(viewer: HubSubject) {
  return (template: { departmentId: number }): ActionRights => ({ edit: can(viewer, "edit", template.departmentId), replace: can(viewer, "replace", template.departmentId), delete: can(viewer, "delete", template.departmentId) });
}
