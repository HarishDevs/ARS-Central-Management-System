import "server-only";
import { withTransaction } from "@/lib/db/transaction";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { getAsset } from "@/lib/db/repositories/assets.repository";
import { discardStaged, insertRecordFiles, listRecordFiles, RecordFileError, type RecordFile, type StagedFile } from "@/server/modules/files";
import { AssetError, appendEvent, asResult, label, lockAsset, type AssetResult } from "@/server/assets/core";
import { can, type AssetViewer } from "@/server/assets/permissions";
import { mayViewAsset, type AssetViewerScope } from "@/server/assets/profile";
import type { AssetActor } from "@/server/assets/context";

// v1.128.0 (spec module 24): an asset's documents (invoice, photos, warranty
// card, anything else) are record files (entity ASSET) with the same size,
// type and signature checks and storage as every other upload. Invoices are
// financial: only people with view_financial see or open them. Files are
// never deleted (record files have no delete in this app); every upload is
// written to the asset's history (DOCUMENT_ADDED) and the audit log.

export const ASSET_DOC_PURPOSES = ["INVOICE", "IMAGE", "WARRANTY", "OTHER"] as const;
export type AssetDocPurpose = (typeof ASSET_DOC_PURPOSES)[number];
export const DOC_PURPOSE_LABEL: Record<AssetDocPurpose, string> = { INVOICE: "Invoice", IMAGE: "Photo", WARRANTY: "Warranty card", OTHER: "Other document" };
export const isDocPurpose = (value: string): value is AssetDocPurpose => (ASSET_DOC_PURPOSES as readonly string[]).includes(value);

// Who may open one of an asset's files: anyone who may see the asset; an
// invoice also needs the financial right.
export function assetFileAllowed(viewer: AssetViewerScope, asset: { custodianUserId: number | null }, file: Pick<RecordFile, "purpose">): boolean {
  if (!mayViewAsset(viewer, asset)) return false;
  if (file.purpose === "INVOICE" && !can(viewer, "view_financial")) return false;
  return true;
}

// The files route's check (app/api/files/[id]): the asset must exist and the viewer must be allowed.
export async function assetFileVisible(file: Pick<RecordFile, "entityId" | "purpose">, viewer: AssetViewerScope): Promise<boolean> {
  const asset = await getAsset(file.entityId);
  return Boolean(asset && assetFileAllowed(viewer, asset, file));
}

export interface AssetDocuments {
  files: RecordFile[];
  withheld: number; // invoices this viewer may not see
}

export async function listAssetDocuments(assetId: number, viewer: AssetViewer): Promise<AssetDocuments> {
  const all = await listRecordFiles("ASSET", assetId);
  const financial = can(viewer, "view_financial");
  const files = all.filter((file) => financial || file.purpose !== "INVOICE");
  return { files, withheld: all.length - files.length };
}

// Adds already-checked, staged files to an asset. The staged files are
// removed again if anything fails, so nothing is left behind.
export async function addAssetDocuments(assetId: number, purpose: string, staged: readonly StagedFile[], actor: AssetActor): Promise<AssetResult<{ count: number }>> {
  const fail = async (result: Extract<AssetResult, { ok: false }>) => {
    await discardStaged(staged);
    return result;
  };
  if (!can(actor, "register")) return fail({ ok: false, code: "FORBIDDEN", message: "You can't add documents to assets." });
  if (!isDocPurpose(purpose)) return fail({ ok: false, code: "INVALID", message: "Choose what kind of document this is.", fieldErrors: { purpose: "Choose a kind." } });
  if (!staged.length) return { ok: false, code: "INVALID", message: "Choose at least one file.", fieldErrors: { attachments: "Choose at least one file." } };
  if (purpose === "IMAGE" && staged.some((file) => !file.contentType.startsWith("image/"))) return fail({ ok: false, code: "INVALID", message: "Photos must be image files (JPG, PNG and the like).", fieldErrors: { attachments: "Photos must be images." } });
  try {
    const result = await asResult(() =>
      withTransaction(async (conn) => {
        const asset = await lockAsset(assetId, conn);
        try {
          await insertRecordFiles("ASSET", asset.id, staged, actor.id, purpose, conn);
        } catch (error) {
          if (error instanceof RecordFileError) throw new AssetError("INVALID", error.message);
          throw error;
        }
        const names = staged.map((file) => file.name).join(", ");
        await appendEvent(asset.id, { type: "DOCUMENT_ADDED", summary: `${DOC_PURPOSE_LABEL[purpose]}${staged.length > 1 ? `s (${staged.length})` : ""} added: ${names}`, actorId: actor.id, payload: { purpose, count: staged.length } }, conn);
        await recordAudit({ actorUserId: actor.id, action: "ASSET_DOCUMENT_ADDED", entityType: "ASSET", entityId: asset.id, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { purpose, count: staged.length, asset: label(asset) } }, conn);
        return { count: staged.length };
      }),
    );
    if (!result.ok) await discardStaged(staged);
    return result;
  } catch (error) {
    await discardStaged(staged);
    throw error;
  }
}
