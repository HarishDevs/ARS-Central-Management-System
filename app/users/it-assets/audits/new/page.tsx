import type { Metadata } from "next";
import { PageHeader } from "@/features/shell/PageHeader";
import { Breadcrumbs } from "@/features/ui/Display";
import { CreateAuditForm } from "@/features/assets/audit/AuditForms";
import { assetPage } from "@/server/assets/context";
import { todayIndia } from "@/server/assets/core";
import { listDepartmentsBasic, listSimple } from "@/lib/db/repositories/assets.repository";
import { listActiveUserOptions } from "@/lib/db/repositories/admin-users.repository";
import { personLabel } from "@/lib/people/label";

export const metadata: Metadata = { title: "New audit" };
export const dynamic = "force-dynamic";

// v1.128.0 (spec §12): create a physical audit (audit managers only).
export default async function Page() {
  await assetPage("audit_manage");
  const [locations, departments, people] = await Promise.all([listSimple("asset_locations"), listDepartmentsBasic(), listActiveUserOptions()]);
  return (
    <>
      <Breadcrumbs items={[{ href: "/users/it-assets", label: "IT Assets" }, { href: "/users/it-assets/audits", label: "Physical audits" }, { label: "New audit" }]} />
      <PageHeader title="New physical audit" description="Choose where to audit (a location, a department, or both), the dates and the auditors. The auditors are told in the app and by email." />
      <CreateAuditForm
        today={todayIndia()}
        locations={locations.filter((item) => item.active).map(({ id, name }) => ({ id, name }))}
        departments={departments.filter((item) => item.active).map(({ id, name }) => ({ id, name }))}
        people={people.map((person) => ({ id: person.id, label: personLabel(person), detail: person.departmentName ?? undefined }))}
      />
    </>
  );
}
