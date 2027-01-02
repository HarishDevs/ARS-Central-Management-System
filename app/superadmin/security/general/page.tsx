import type { Metadata } from "next";
import { PageHeader } from "@/features/shell/PageHeader";
import { requireArea } from "@/server/authorization/guards";
import { SettingsGroupSection, SettingsHistory } from "@/features/superadmin/SettingsGroupSection";
import { OverduePreviewPanel } from "@/features/superadmin/OverduePreviewPanel";
import { listPreviewPeople } from "@/server/reports/overdue/service";

export const metadata: Metadata = { title: "General" };
export const dynamic = "force-dynamic";

// v1.84.0 (D-411, owner's redesign): Security & access → General (the app's
// name, timezone, the maintenance notice and the other app-wide basics).
export default async function GeneralSettingsPage() {
  const session = await requireArea("superadmin");
  // v1.100.0 (D-520): the daily overdue report's preview, next to its switch.
  const people = await listPreviewPeople();
  return (
    <>
      <PageHeader title="General" description="The application name, timezone, the maintenance notice shown at the top of every page, the daily overdue report and the other app-wide basics. Every change is recorded." />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-6">
          <SettingsGroupSection group="GENERAL" testId="settings-general" />
          <OverduePreviewPanel people={people} email={session.user.email} />
          {/* v1.129.0 (D-801): the same switches as Admin → Set-up → Voice dictation. */}
          <SettingsGroupSection group="VOICE" testId="settings-voice" />
          {/* v1.131.0 (D-843): Template Hub's file size and retention. */}
          <SettingsGroupSection group="TEMPLATE_HUB" testId="settings-template-hub" />
        </div>
        <SettingsHistory groups={["GENERAL", "VOICE", "TEMPLATE_HUB"]} />
      </div>
    </>
  );
}
