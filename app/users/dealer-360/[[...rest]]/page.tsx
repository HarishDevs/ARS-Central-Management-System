import type { Metadata } from "next";
import Link from "next/link";
import { Archive } from "lucide-react";
import { requireArea } from "@/server/authorization/guards";
import { getConnection } from "@/lib/db/repositories/salesforce.repository";

export const metadata: Metadata = { title: "Dealer 360 (retired)" };
export const dynamic = "force-dynamic";

// v1.130.0 (D-820, D-821): Dealer 360 retired; its old addresses (the list and
// every account page) show this notice inside the /users shell instead of a 404.
// Every signed-in person may see it (no Salesforce scope check). "Open Salesforce"
// only while Salesforce is connected (the instance address, never a token).
async function salesforceUrl(): Promise<string | null> {
  const connection = await getConnection().catch(() => null);
  if (connection?.status !== "CONNECTED" || !connection.instanceUrl) return null;
  return /^https:\/\/[^\s/]+/i.test(connection.instanceUrl) ? connection.instanceUrl : null;
}

export default async function Dealer360RetiredPage() {
  await requireArea("users");
  const salesforce = await salesforceUrl();
  return (
    <div className="flex min-h-[50vh] flex-col items-center justify-center gap-4 px-4 py-12 text-center" data-testid="dealer360-retired">
      <span aria-hidden="true" className="flex h-12 w-12 items-center justify-center rounded-full bg-surface-muted text-ink-muted">
        <Archive className="h-6 w-6" />
      </span>
      <h1 className="text-page-title">Dealer 360 has been retired</h1>
      <p className="max-w-md text-ink-muted">
        Dealer 360 was removed on 27 Dec 2026 (v1.130.0). Dealer accounts are in Salesforce itself; projects can now create tasks from Salesforce records with project rules (Customize → Automations → &lsquo;A Salesforce record matches conditions&rsquo;).
      </p>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Link href="/users" className="btn-primary btn-compact">
          Go to Home
        </Link>
        {salesforce && (
          <a href={salesforce} target="_blank" rel="noopener noreferrer" className="btn-secondary btn-compact" data-testid="dealer360-retired-salesforce">
            Open Salesforce
          </a>
        )}
      </div>
    </div>
  );
}
