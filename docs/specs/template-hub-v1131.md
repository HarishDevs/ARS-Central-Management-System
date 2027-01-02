# Template Hub (v1.131.0): the owner's spec

Owner, 2 Jan 2027: a full master spec pasted to the coordinator, who relayed it to the build agent with the owner's standing instruction to go ahead on the recommendations without asking and report at the end. This file keeps it in the repo (in spirit; the decisions taken on its open points are D-840.. in DEVELOPMENT-MEMORY).

## Purpose
A department-wise repository of standard document templates (Word .doc / .docx and PDF only). Employees preview and download their department's templates, fill them outside the CMS and submit them through the existing processes.

## An independent module
Its own tables, APIs (`/api/template-hub/...`), permissions and UI. Its business logic is **not** integrated with Tasks, Meetings, Tickets, Approvals or any other module. It **reuses** the CMS sign-in and sessions, users (employee master), the departments master, the roles / permission architecture, the design system, toasts, the audit log, file storage (UPLOAD_DIR), the job runner and backups. Employee and department data are never duplicated (department IDs only).

## Sidebar
"Template Hub": All Departments (Admin / Super Admin), My Department, My Templates (Department PC), Recycle Bin (authorised). Employees land straight in their department.

## Roles
- **Super Admin:** everything, including permanent delete, assigning Department PCs and all activity.
- **Admin** (the CMS Admin area role, the IT team): all departments: view, upload, replace, delete, restore, search, see uploaded / updated by. Permanent delete is the Super Admin's only.
- **Department PC** (person in charge): designated employees, several per department, rows in `department_template_permissions` (can_upload, can_replace, can_delete, can_restore, is_active); their own department(s) only, enforced on the server (the department id is never trusted from the request for a PC); may see their department's activity.
- **Employee:** their own department's active templates: view, search, preview, download, recently updated. Nothing else.

## Screens
- **Landing:** title, "Access and manage department-wise standard templates.", total template count, Upload New Template (authorised), permission-aware search (name, description, category, file name), department cards for Admin / Super Admin (name, icon, active count, View Templates); employees and PCs see only their department. No dashboards or charts.
- **Department repository:** breadcrumb, name, count, in-department search, Upload; table: Template Name, Description, Category, File Type (Word / PDF), File Size, Uploaded By, Last Updated, Actions (Preview, Download; Edit details, Replace, Delete for PC / Admin / Super Admin). Empty state exactly: "No templates have been uploaded for this department yet." (Upload only for PCs / admins). Filters: department (admins), file type, category, recently updated; sorts: recently updated, name A–Z / Z–A, recently uploaded; server-side pagination and indexes.
- **Upload:** department (required; any active one for Admin / Super Admin; locked for a PC), template name (required), description, category, file (required). Only .doc / .docx / .pdf: extension AND MIME AND magic bytes (PDF `%PDF-`; DOCX a ZIP with `[Content_Types].xml` and `word/`; DOC an OLE compound file `D0 CF 11 E0`); refuse empty, corrupt, executables / scripts, macro-enabled (.docm) and anything else; maximum size a Super Admin setting (default 20 MB); server-generated storage names; no path traversal; stored outside the public root under UPLOAD_DIR (`template-hub/<departmentId>/<generated>`); paths never exposed. Metadata, activity and the CMS audit entry in one transaction; a toast.
- **Replace:** the same record id; shows the current file; confirm; atomic (the new file written and checked before the database switches; on failure the old file stays); the previous file goes to a protected archive (downloadable by no one; removed with the template's permanent deletion or after a retention period). No version-control screen.
- **Delete / Recycle Bin:** a confirmation naming the template; soft delete (deleted_by / deleted_at), gone from lists, search and counts; the Recycle Bin lists name, department, original uploader, deleted by, date, Restore; kept 30 days (configurable), then the job runner removes file and row; the Super Admin can delete permanently at once. Old download / preview addresses of a deleted template answer 404.
- **Preview / download:** signed-in, authorised endpoints only; every download recorded (DOWNLOAD). PDF: served inline (`Content-Disposition: inline`, the right type, `X-Content-Type-Options: nosniff`) into the browser's own PDF viewer. Word: **never sent to an outside service**; a .docx is rendered on the server to sanitised HTML; if that fails, and for a legacy .doc: "Preview is unavailable for this document. Please download the file to view it." Download = the original bytes, named template name + extension (safely encoded).
- **Activity:** own table `department_template_activity` (UPLOAD, REPLACE, DELETE, RESTORE, PERMANENT_DELETE, DOWNLOAD, UPDATE_DETAILS) plus the CMS audit log for management actions; an Activity view for Admin / Super Admin (all) and PCs (their department); employees none.
- **Department PCs:** an admin page to pick an employee, a department and the four permissions.

## Feature switch
`features.template_hub`, default **Off** (Off / IT team only / On). Off: no menu; pages and APIs 404.

## Out of scope
In-CMS editing, online form filling, signatures, approval workflows, tasks, meetings, collaboration, a version-management screen, document generation, AI, submission tracking, dashboards; no email / WhatsApp per upload or download.
