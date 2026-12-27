import type { Metadata } from "next";
import { randomBytes } from "node:crypto";
import { redirect } from "next/navigation";
import { PageHeader } from "@/features/shell/PageHeader";
import { EmptyState } from "@/features/ui/Display";
import { assetPage } from "@/server/assets/context";
import { assetTagOnly, mayViewAsset } from "@/server/assets/profile";
import { recordScan } from "@/server/assets/scan";
import { findAssetIdByToken, getAsset } from "@/lib/db/repositories/assets.repository";
import { logError } from "@/lib/logging/logger";

export const metadata: Metadata = { title: "IT asset" };
export const dynamic = "force-dynamic";

// v1.128.0 (spec §9): where an asset's QR label leads. Someone who may see
// the asset goes straight to its profile; anyone else sees only that it is
// an ARS asset and its Asset ID (never the holder, money or network data).
// Every scan is logged (asset_scan_log, server/assets/scan.ts).
export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const { actor } = await assetPage();
  const { token } = await params;
  // The scan log (camera page and this page share it). A logging failure never blocks the answer.
  try {
    await recordScan({ rawValue: `/users/it-assets/q/${token}`.slice(0, 300), scanKey: `qr-${randomBytes(12).toString("base64url")}`, context: "LOOKUP" }, actor);
  } catch (error) {
    logError("QR landing scan log failed", error);
  }
  const id = await findAssetIdByToken(token);
  const asset = id ? await getAsset(id) : null;
  if (asset && mayViewAsset(actor, asset)) redirect(`/users/it-assets/${asset.id}`);
  const tag = id ? await assetTagOnly(id) : null;
  return (
    <>
      <PageHeader title="IT asset" />
      {tag ? (
        <EmptyState title="This asset belongs to ARS" body={`Asset ID: ${tag.assetTag ?? "not yet registered"}. If you found it or need it, contact the IT team.`} />
      ) : (
        <EmptyState title="This QR code isn't recognised" body="It may be damaged or not an ARS asset label. Type the Asset ID on the Scan page instead, or contact the IT team." />
      )}
    </>
  );
}
