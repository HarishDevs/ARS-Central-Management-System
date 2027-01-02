"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { UserPlus } from "lucide-react";
import { Button } from "@/features/ui/Button";
import { PersonSelect, type PersonChoice } from "@/features/ui/PersonSelect";
import { useToast } from "@/features/ui/Toast";
import { hubCall } from "@/features/template-hub/client";

// v1.131.0 (Template Hub, D-849): add a Department PC (an employee, a
// department and what they may do there) and change or switch off the ones
// there are. IT (Admins) and the Super Admin; the server checks again.
const FLAGS = [
  { key: "canUpload", label: "Upload" },
  { key: "canReplace", label: "Replace" },
  { key: "canDelete", label: "Delete" },
  { key: "canRestore", label: "Restore" },
] as const;
type Flags = Record<(typeof FLAGS)[number]["key"], boolean>;

export interface PcView extends Flags {
  id: number;
  userId: number;
  userName: string;
  userLogin: string;
  userActive: boolean;
  departmentId: number;
  departmentName: string;
  active: boolean;
  updated: string;
}

function useSave() {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(body: Record<string, unknown>): Promise<boolean> {
    setBusy(true);
    setError(null);
    const result = await hubCall("/api/template-hub/department-pcs", { method: "POST", json: body });
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return false;
    }
    toast({ tone: "success", title: result.message });
    router.refresh();
    return true;
  }
  return { busy, error, save };
}

export function AddPcForm({ people, departments }: { people: PersonChoice[]; departments: { id: number; name: string }[] }) {
  const { busy, error, save } = useSave();
  const [userId, setUserId] = useState<number | null>(null);
  const [departmentId, setDepartmentId] = useState("");
  const [flags, setFlags] = useState<Flags>({ canUpload: true, canReplace: true, canDelete: true, canRestore: true });
  return (
    <form
      className="card space-y-4 p-5"
      data-testid="pc-add-form"
      onSubmit={async (event) => {
        event.preventDefault();
        if (await save({ userId, departmentId, ...flags, active: true })) {
          setUserId(null);
          setDepartmentId("");
        }
      }}
    >
      <h2 className="text-section">Add a Department PC</h2>
      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <span className="field-label" id="pc-person-label">
            Employee *
          </span>
          <PersonSelect options={people} value={userId} onChange={setUserId} ariaLabel="Employee" testId="pc-person" />
        </div>
        <label className="block">
          <span className="field-label">Department *</span>
          <select className="field-input" value={departmentId} onChange={(event) => setDepartmentId(event.currentTarget.value)} data-testid="pc-department">
            <option value="">Choose a department</option>
            {departments.map((department) => (
              <option key={department.id} value={department.id}>
                {department.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <fieldset>
        <legend className="field-label">May</legend>
        <div className="flex flex-wrap gap-4">
          {FLAGS.map((flag) => (
            <label key={flag.key} className="flex items-center gap-2 text-label">
              <input type="checkbox" className="h-5 w-5" checked={flags[flag.key]} onChange={(event) => setFlags({ ...flags, [flag.key]: event.currentTarget.checked })} data-testid={`pc-add-${flag.key}`} />
              {flag.label}
            </label>
          ))}
        </div>
      </fieldset>
      {error && (
        <p role="alert" className="rounded-md border border-danger-200 bg-danger-50 px-3 py-2 text-label text-danger-600" data-testid="pc-error">
          {error}
        </p>
      )}
      <Button type="submit" loading={busy} loadingLabel="Saving…" icon={<UserPlus aria-hidden="true" className="h-4 w-4" />} data-testid="pc-add-submit">
        Add Department PC
      </Button>
    </form>
  );
}

export function PcRowEditor({ row }: { row: PcView }) {
  const { busy, error, save } = useSave();
  const [flags, setFlags] = useState<Flags>({ canUpload: row.canUpload, canReplace: row.canReplace, canDelete: row.canDelete, canRestore: row.canRestore });
  const changed = FLAGS.some((flag) => flags[flag.key] !== row[flag.key]);
  return (
    <div className="flex flex-wrap items-center gap-3" data-testid="pc-row-editor">
      {FLAGS.map((flag) => (
        <label key={flag.key} className="flex items-center gap-1.5 text-label">
          <input type="checkbox" className="h-5 w-5" checked={flags[flag.key]} disabled={!row.active || busy} onChange={(event) => setFlags({ ...flags, [flag.key]: event.currentTarget.checked })} aria-label={`${flag.label}: ${row.userName}, ${row.departmentName}`} />
          {flag.label}
        </label>
      ))}
      {row.active && changed && (
        <Button size="sm" loading={busy} onClick={() => void save({ userId: row.userId, departmentId: row.departmentId, ...flags, active: true })} data-testid="pc-row-save">
          Save
        </Button>
      )}
      <Button variant={row.active ? "danger-quiet" : "secondary"} size="sm" loading={busy} onClick={() => void save({ userId: row.userId, departmentId: row.departmentId, ...(row.active || FLAGS.some((flag) => flags[flag.key]) ? flags : { canUpload: true, canReplace: true, canDelete: true, canRestore: true }), active: !row.active })} data-testid={row.active ? "pc-row-off" : "pc-row-on"}>
        {row.active ? "Switch off" : "Switch on again"}
      </Button>
      {error && (
        <p role="alert" className="w-full text-label text-danger-600">
          {error}
        </p>
      )}
    </div>
  );
}
