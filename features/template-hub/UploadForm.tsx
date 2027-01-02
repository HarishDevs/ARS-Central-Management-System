"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import { Upload } from "lucide-react";
import { Button } from "@/features/ui/Button";
import { useToast } from "@/features/ui/Toast";
import { hubCall, formatBytes } from "@/features/template-hub/client";

// v1.131.0 (Template Hub): upload a new template. The department list holds
// only the departments the server said this person may upload to (a
// Department PC with one department sees it fixed); the server checks again
// and never takes the department on trust (D-842). The file is checked here
// for a quick answer (type, size) and fully on the server (D-844).
const ACCEPT = ".pdf,.doc,.docx";

export function UploadForm({ departments, fixedDepartmentId, categories, maxMb }: { departments: { id: number; name: string }[]; fixedDepartmentId: number | null; categories: string[]; maxMb: number }) {
  const router = useRouter();
  const toast = useToast();
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const [chosen, setChosen] = useState<File | null>(null);
  const locked = departments.length === 1 ? departments[0]! : null;

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    if (locked) data.set("departmentId", String(locked.id));
    const file = data.get("file");
    if (!(file instanceof File) || file.size === 0) return setError({ message: file instanceof File && file.name ? "The file is empty." : "Choose the file to upload.", field: "file" });
    const ext = file.name.toLowerCase().split(".").pop() ?? "";
    if (!["pdf", "doc", "docx"].includes(ext)) return setError({ message: ext === "docm" ? "Macro-enabled Word files (.docm) can't be uploaded. Save it as .docx without macros." : "Only Word (.doc, .docx) and PDF files can be uploaded.", field: "file" });
    if (file.size > maxMb * 1024 * 1024) return setError({ message: `The file is larger than ${maxMb} MB.`, field: "file" });
    setBusy(true);
    setError(null);
    const result = await hubCall("/api/template-hub/templates", { method: "POST", form: data });
    setBusy(false);
    if (!result.ok) return setError({ message: result.message, field: result.field });
    toast({ tone: "success", title: result.message });
    const departmentId = Number(data.get("departmentId"));
    const made = (result.value as { id?: number } | undefined)?.id;
    router.push(made ? `/users/template-hub/templates/${made}` : `/users/template-hub/departments/${departmentId}`);
  }

  const invalid = (field: string) => (error?.field === field ? true : undefined);
  return (
    <form ref={form} onSubmit={submit} className="card max-w-2xl space-y-4 p-5" data-testid="template-upload-form" noValidate>
      {locked ? (
        <div>
          <span className="field-label">Department</span>
          <p className="text-body" data-testid="upload-department-locked">
            {locked.name}
          </p>
          <input type="hidden" name="departmentId" value={locked.id} />
        </div>
      ) : (
        <label className="block">
          <span className="field-label">
            Department <span aria-hidden="true">*</span>
          </span>
          <select name="departmentId" required className="field-input" defaultValue={fixedDepartmentId ?? ""} aria-invalid={invalid("departmentId")} data-testid="upload-department">
            <option value="">Choose a department</option>
            {departments.map((department) => (
              <option key={department.id} value={department.id}>
                {department.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="block">
        <span className="field-label">
          Template name <span aria-hidden="true">*</span>
        </span>
        <input name="name" required maxLength={150} className="field-input" aria-invalid={invalid("name")} data-testid="upload-name" autoComplete="off" />
      </label>
      <label className="block">
        <span className="field-label">Description</span>
        <textarea name="description" maxLength={1000} rows={3} className="field-input h-auto py-2" aria-invalid={invalid("description")} data-testid="upload-description" />
      </label>
      <label className="block">
        <span className="field-label">Category</span>
        <input name="category" maxLength={80} className="field-input" list={`${id}-categories`} aria-invalid={invalid("category")} data-testid="upload-category" autoComplete="off" placeholder="e.g. Forms, Letters, Checklists" />
        <datalist id={`${id}-categories`}>
          {categories.map((category) => (
            <option key={category} value={category} />
          ))}
        </datalist>
      </label>
      <label className="block">
        <span className="field-label">
          File <span aria-hidden="true">*</span>
        </span>
        <input
          type="file"
          name="file"
          required
          accept={ACCEPT}
          className="block w-full text-label file:mr-3 file:rounded-md file:border file:border-line file:bg-surface file:px-3 file:py-1.5 file:text-label file:font-medium file:text-ink"
          aria-invalid={invalid("file")}
          aria-describedby={`${id}-file-hint`}
          data-testid="upload-file"
          onChange={(event) => setChosen(event.currentTarget.files?.[0] ?? null)}
        />
        <span id={`${id}-file-hint`} className="mt-1 block text-caption text-ink-muted">
          Word (.doc, .docx) or PDF, up to {maxMb} MB. {chosen ? `Chosen: ${chosen.name} (${formatBytes(chosen.size)}).` : ""}
        </span>
      </label>
      {error && (
        <p role="alert" className="rounded-md border border-danger-200 bg-danger-50 px-3 py-2 text-label text-danger-600" data-testid="upload-error">
          {error.message}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" loading={busy} loadingLabel="Uploading…" icon={<Upload aria-hidden="true" className="h-4 w-4" />} data-testid="upload-submit">
          Upload template
        </Button>
        <Button variant="secondary" onClick={() => router.back()} disabled={busy}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
