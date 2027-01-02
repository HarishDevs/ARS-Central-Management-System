"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Download, Eye, MoreHorizontal, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "@/features/ui/Button";
import { ConfirmDialog, Dialog } from "@/features/ui/Dialog";
import { Menu } from "@/features/ui/Menu";
import { useToast } from "@/features/ui/Toast";
import { formatBytes, hubCall } from "@/features/template-hub/client";

// v1.131.0 (Template Hub): what can be done with one template. Everyone who
// sees it: Preview (the template's page) and Download. Department PCs (by
// their permissions) and IT: Edit details, Replace file, Delete, each in a
// dialog; the server checks every one again.
export interface ActionTemplate {
  id: number;
  name: string;
  description: string | null;
  category: string | null;
  fileName: string;
  size: number;
  typeLabel: string;
  lastUpdated: string;
}

export interface ActionRights {
  edit: boolean;
  replace: boolean;
  delete: boolean;
}

type Open = "edit" | "replace" | "delete" | null;

export function TemplateActions({ template, rights, layout = "row", categories = [], afterDelete }: { template: ActionTemplate; rights: ActionRights; layout?: "row" | "page"; categories?: string[]; afterDelete?: string }) {
  const [open, setOpen] = useState<Open>(null);
  const manage = rights.edit || rights.replace || rights.delete;
  const download = `/api/template-hub/templates/${template.id}/download`;
  const items = [
    ...(rights.edit ? [{ label: "Edit details", icon: <Pencil aria-hidden="true" className="h-4 w-4" />, onSelect: () => setOpen("edit"), testId: "action-edit" }] : []),
    ...(rights.replace ? [{ label: "Replace file", icon: <RefreshCw aria-hidden="true" className="h-4 w-4" />, onSelect: () => setOpen("replace"), testId: "action-replace" }] : []),
    ...(rights.delete ? [{ label: "Delete", tone: "danger" as const, icon: <Trash2 aria-hidden="true" className="h-4 w-4" />, onSelect: () => setOpen("delete"), testId: "action-delete" }] : []),
  ];
  return (
    <>
      {layout === "row" ? (
        <div className="flex flex-wrap items-center gap-1 md:flex-nowrap" data-testid="template-actions">
          <Link href={`/users/template-hub/templates/${template.id}`} className="btn-ghost btn-compact" aria-label={`Preview ${template.name}`} data-testid="action-preview">
            <Eye aria-hidden="true" className="h-4 w-4" /> Preview
          </Link>
          <a href={download} className="btn-ghost btn-compact" aria-label={`Download ${template.name}`} data-testid="action-download" download>
            <Download aria-hidden="true" className="h-4 w-4" /> Download
          </a>
          {manage && <Menu label={`More actions for ${template.name}`} trigger={<MoreHorizontal aria-hidden="true" className="h-4 w-4" />} items={items} testId="action-more" />}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2" data-testid="template-page-actions">
          <a href={download} className="btn-primary" data-testid="page-download" download>
            <Download aria-hidden="true" className="h-4 w-4" /> Download
          </a>
          {rights.edit && (
            <Button variant="secondary" onClick={() => setOpen("edit")} icon={<Pencil aria-hidden="true" className="h-4 w-4" />} data-testid="page-edit">
              Edit details
            </Button>
          )}
          {rights.replace && (
            <Button variant="secondary" onClick={() => setOpen("replace")} icon={<RefreshCw aria-hidden="true" className="h-4 w-4" />} data-testid="page-replace">
              Replace file
            </Button>
          )}
          {rights.delete && (
            <Button variant="danger-quiet" onClick={() => setOpen("delete")} icon={<Trash2 aria-hidden="true" className="h-4 w-4" />} data-testid="page-delete">
              Delete
            </Button>
          )}
        </div>
      )}
      {open === "edit" && <EditDialog template={template} categories={categories} onClose={() => setOpen(null)} />}
      {open === "replace" && <ReplaceDialog template={template} onClose={() => setOpen(null)} />}
      {open === "delete" && <DeleteDialog template={template} onClose={() => setOpen(null)} afterDelete={afterDelete} />}
    </>
  );
}

function ErrorLine({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="mt-3 rounded-md border border-danger-200 bg-danger-50 px-3 py-2 text-label text-danger-600" data-testid="dialog-error">
      {message}
    </p>
  );
}

function EditDialog({ template, categories, onClose }: { template: ActionTemplate; categories: string[]; onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    const result = await hubCall(`/api/template-hub/templates/${template.id}`, { method: "PATCH", json: { name: data.get("name"), description: data.get("description"), category: data.get("category") } });
    setBusy(false);
    if (!result.ok) return setError(result.message);
    toast({ tone: "success", title: result.message });
    onClose();
    router.refresh();
  }
  return (
    <Dialog open onClose={onClose} title="Edit template details" description={`The file stays as it is (${template.fileName}).`} locked={busy} guardDraft testId="edit-dialog">
      <form onSubmit={save} className="space-y-3" id="template-edit-form">
        <label className="block">
          <span className="field-label">Template name *</span>
          <input name="name" required maxLength={150} defaultValue={template.name} className="field-input" data-autofocus data-testid="edit-name" />
        </label>
        <label className="block">
          <span className="field-label">Description</span>
          <textarea name="description" maxLength={1000} rows={3} defaultValue={template.description ?? ""} className="field-input h-auto py-2" data-testid="edit-description" />
        </label>
        <label className="block">
          <span className="field-label">Category</span>
          <input name="category" maxLength={80} defaultValue={template.category ?? ""} className="field-input" list="template-edit-categories" data-testid="edit-category" autoComplete="off" />
          <datalist id="template-edit-categories">
            {categories.map((category) => (
              <option key={category} value={category} />
            ))}
          </datalist>
        </label>
        <ErrorLine message={error} />
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" size="sm" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" size="sm" loading={busy} loadingLabel="Saving…" data-testid="edit-save">
            Save details
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function ReplaceDialog({ template, onClose }: { template: ActionTemplate; onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [confirming, setConfirming] = useState(false);
  async function send() {
    if (!file) return;
    const form = new FormData();
    form.set("file", file);
    setBusy(true);
    const result = await hubCall(`/api/template-hub/templates/${template.id}/replace`, { method: "POST", form });
    setBusy(false);
    if (!result.ok) {
      setConfirming(false);
      return setError(result.message);
    }
    toast({ tone: "success", title: result.message });
    onClose();
    router.refresh();
  }
  // One window in two steps (choose the file, then confirm), so closing one
  // window never closes the other.
  return (
    <Dialog open onClose={onClose} title={confirming ? `Replace the file of "${template.name}"?` : "Replace the file"} description={confirming ? undefined : "The template keeps its name, details and address; people download the new file from now on. The current file is kept in a protected archive that nobody can download."} locked={busy} testId="replace-dialog">
      {confirming ? (
        <div data-testid="replace-confirm">
          <p className="text-body">
            <span className="font-medium [overflow-wrap:anywhere]">{template.fileName}</span> will be replaced by <span className="font-medium [overflow-wrap:anywhere]">{file?.name ?? "the new file"}</span>. Everyone will download the new file from now on.
          </p>
          <ErrorLine message={error} />
          <div className="flex justify-end gap-2 pt-4">
            <Button variant="secondary" size="sm" onClick={() => setConfirming(false)} disabled={busy}>
              Back
            </Button>
            <Button size="sm" loading={busy} loadingLabel="Replacing…" onClick={() => void send()} data-testid="replace-confirm-yes">
              Yes, replace the file
            </Button>
          </div>
        </div>
      ) : (
        <>
          <dl className="grid gap-2 rounded-md border border-line bg-surface-muted p-3 text-label sm:grid-cols-2" data-testid="replace-current">
            <div>
              <dt className="text-caption text-ink-muted">Current file</dt>
              <dd className="break-words">{template.fileName}</dd>
            </div>
            <div>
              <dt className="text-caption text-ink-muted">Type and size</dt>
              <dd>
                {template.typeLabel}, {formatBytes(template.size)}
              </dd>
            </div>
            <div>
              <dt className="text-caption text-ink-muted">Last updated</dt>
              <dd>{template.lastUpdated}</dd>
            </div>
          </dl>
          <label className="mt-4 block">
            <span className="field-label">New file *</span>
            <input
              type="file"
              accept=".pdf,.doc,.docx"
              className="block w-full text-label file:mr-3 file:rounded-md file:border file:border-line file:bg-surface file:px-3 file:py-1.5 file:text-label file:font-medium file:text-ink"
              onChange={(event) => {
                setFile(event.currentTarget.files?.[0] ?? null);
                setError(null);
              }}
              data-testid="replace-file"
            />
            <span className="mt-1 block text-caption text-ink-muted">Word (.doc, .docx) or PDF.</span>
          </label>
          <ErrorLine message={error} />
          <div className="flex justify-end gap-2 pt-4">
            <Button variant="secondary" size="sm" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button size="sm" disabled={!file} onClick={() => setConfirming(true)} data-testid="replace-next">
              Replace file
            </Button>
          </div>
        </>
      )}
    </Dialog>
  );
}

function DeleteDialog({ template, onClose, afterDelete }: { template: ActionTemplate; onClose: () => void; afterDelete?: string }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function remove() {
    setBusy(true);
    const result = await hubCall(`/api/template-hub/templates/${template.id}`, { method: "DELETE" });
    setBusy(false);
    if (!result.ok) return setError(result.message);
    toast({ tone: "success", title: result.message });
    onClose();
    if (afterDelete) router.push(afterDelete);
    else router.refresh();
  }
  return (
    <ConfirmDialog open title={`Delete "${template.name}"?`} body="It goes to the Recycle Bin: nobody can find, preview or download it, and it can be restored until it is removed for good." confirmLabel="Yes, delete it" busyLabel="Deleting…" tone="danger" busy={busy} onCancel={onClose} onConfirm={() => void remove()}>
      <ErrorLine message={error} />
    </ConfirmDialog>
  );
}
