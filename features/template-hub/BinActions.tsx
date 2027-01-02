"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { RotateCcw, Trash2 } from "lucide-react";
import { Button } from "@/features/ui/Button";
import { ConfirmDialog } from "@/features/ui/Dialog";
import { useToast } from "@/features/ui/Toast";
import { hubCall } from "@/features/template-hub/client";

// v1.131.0 (Template Hub): Restore (IT, and Department PCs allowed to restore
// in that department) and Delete permanently (the Super Admin only) in the
// Recycle Bin. Both ask first; the server checks both again.
export function BinActions({ id, name, canRestore, canPurge }: { id: number; name: string; canRestore: boolean; canPurge: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [asking, setAsking] = useState<"restore" | "purge" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(kind: "restore" | "purge") {
    setBusy(true);
    const result = await hubCall(kind === "restore" ? `/api/template-hub/templates/${id}/restore` : `/api/template-hub/templates/${id}/permanent`, { method: kind === "restore" ? "POST" : "DELETE" });
    setBusy(false);
    if (!result.ok) return setError(result.message);
    setAsking(null);
    toast({ tone: "success", title: result.message });
    router.refresh();
  }
  return (
    <div className="flex flex-wrap gap-1" data-testid="bin-actions">
      {canRestore && (
        <Button variant="secondary" size="sm" icon={<RotateCcw aria-hidden="true" className="h-4 w-4" />} onClick={() => (setError(null), setAsking("restore"))} aria-label={`Restore ${name}`} data-testid="bin-restore">
          Restore
        </Button>
      )}
      {canPurge && (
        <Button variant="danger-quiet" size="sm" icon={<Trash2 aria-hidden="true" className="h-4 w-4" />} onClick={() => (setError(null), setAsking("purge"))} aria-label={`Delete ${name} permanently`} data-testid="bin-purge">
          Delete permanently
        </Button>
      )}
      <ConfirmDialog
        open={asking !== null}
        title={asking === "purge" ? `Delete "${name}" permanently?` : `Restore "${name}"?`}
        body={asking === "purge" ? "The file and its record are removed for good, with any file a replace archived. This can't be undone (the activity keeps a line that it was deleted)." : "It returns to its department's list with the same name, details and file."}
        confirmLabel={asking === "purge" ? "Yes, delete permanently" : "Yes, restore it"}
        busyLabel={asking === "purge" ? "Deleting…" : "Restoring…"}
        tone={asking === "purge" ? "danger" : "primary"}
        busy={busy}
        onCancel={() => setAsking(null)}
        onConfirm={() => asking && void run(asking)}
      >
        {error && (
          <p role="alert" className="mt-3 rounded-md border border-danger-200 bg-danger-50 px-3 py-2 text-label text-danger-600" data-testid="dialog-error">
            {error}
          </p>
        )}
      </ConfirmDialog>
    </div>
  );
}
