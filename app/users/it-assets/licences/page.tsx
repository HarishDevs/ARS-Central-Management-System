import type { Metadata } from "next";
import Link from "next/link";
import { ListPage, cellLabel } from "@/features/ui/ListPage";
import { Badge, EmptyState } from "@/features/ui/Display";
import { inr, Withheld } from "@/features/assets/AssetParts";
import { OpsForm, Reveal } from "@/features/assets/ops/OpsForm";
import { licenceFields } from "@/features/assets/ops/licence-fields";
import { opt, personChoices } from "@/features/assets/ops/people";
import { BILLING_LABEL } from "@/features/assets/ops/rules";
import { assetPage } from "@/server/assets/context";
import { can } from "@/server/assets/permissions";
import { listLicences } from "@/server/assets/licences";
import { vendorOptions } from "@/server/assets/vendors";
import { listDepartmentsBasic } from "@/lib/db/repositories/assets.repository";
import { formatDate } from "@/lib/format/date";
import { saveLicenceAction } from "@/app/users/it-assets/actions-ops";

export const metadata: Metadata = { title: "Software licences" };
export const dynamic = "force-dynamic";

// v1.128.0 (modules 21, 22): software licences and subscriptions, seats in
// use, and renewals coming up (within the alert days in IT Assets settings).
const VIEWS = [
  ["all", "All"],
  ["renewing", "Renewing soon"],
  ["LICENSE", "Licences"],
  ["SUBSCRIPTION", "Subscriptions"],
] as const;

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { actor } = await assetPage("view_all");
  const params = await searchParams;
  const view = VIEWS.find(([key]) => key === params.view)?.[0] ?? "all";
  const edit = can(actor, "licences");
  const money = can(actor, "view_financial");
  const [{ rows, alertDays }, vendors, departments, people] = await Promise.all([
    listLicences(actor, { renewing: view === "renewing", kind: view === "LICENSE" || view === "SUBSCRIPTION" ? view : undefined, q: params.q?.slice(0, 80) }),
    edit ? vendorOptions() : Promise.resolve([]),
    edit ? listDepartmentsBasic() : Promise.resolve([]),
    edit ? personChoices() : Promise.resolve([]),
  ]);
  return (
    <ListPage
      title="Software licences"
      description={`Licences and subscriptions with their seats. "Renewing soon" lists those renewing within ${alertDays} days.`}
      meta={`${rows.length} item${rows.length === 1 ? "" : "s"}`}
      action={
        edit ? (
          <Reveal label="Add licence" testId="add-licence">
            <OpsForm action={saveLicenceAction} fields={licenceFields(null, { vendors: opt(vendors), departments: opt(departments.filter((d) => d.active)), people }, money)} submitLabel="Add" testId="licence-form" />
          </Reveal>
        ) : undefined
      }
      toolbar={
        <div className="mb-3 flex flex-wrap items-center gap-2" role="group" aria-label="View">
          {VIEWS.map(([key, label]) => (
            <Link key={key} href={`/users/it-assets/licences?view=${key}`} aria-current={view === key ? "page" : undefined} className={`rounded-full border px-3 py-1 text-label ${view === key ? "border-primary-600 bg-primary-50 text-primary-700" : "border-line text-ink-muted hover:bg-surface-muted"}`}>
              {label}
            </Link>
          ))}
        </div>
      }
    >
      {rows.length === 0 ? (
        <EmptyState title="Nothing here" body={edit ? "Add the software licences and subscriptions the company pays for." : undefined} />
      ) : (
        <div className="card overflow-x-auto">
          <table className="data-table" data-testid="licence-list">
            <caption className="sr-only">Licences</caption>
            <thead>
              <tr>
                <th scope="col">Licence</th>
                <th scope="col">Name</th>
                <th scope="col">Vendor</th>
                <th scope="col" className="text-right">Seats used</th>
                <th scope="col">Billing</th>
                <th scope="col">Renewal</th>
                {money && <th scope="col" className="text-right">Cost</th>}
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td data-card-title {...cellLabel("Licence")}>
                    <Link href={`/users/it-assets/licences/${row.id}`} className="link font-mono whitespace-nowrap">
                      {row.licenseNo}
                    </Link>
                  </td>
                  <td {...cellLabel("Name")}>
                    {row.name} {row.kind === "SUBSCRIPTION" && <Badge tone="info">Subscription</Badge>}
                  </td>
                  <td {...cellLabel("Vendor")}>{row.vendorName ?? row.publisher ?? "—"}</td>
                  <td {...cellLabel("Seats used")} className="text-right tabular-nums">
                    {row.used} / {row.seats}
                  </td>
                  <td {...cellLabel("Billing")}>{BILLING_LABEL[row.billingCycle as keyof typeof BILLING_LABEL] ?? row.billingCycle}</td>
                  <td {...cellLabel("Renewal")} className="whitespace-nowrap">
                    {row.renewalDate ? formatDate(row.renewalDate) : "—"} {row.renewingSoon && <Badge tone="warning">Soon</Badge>}
                  </td>
                  {money && (
                    <td {...cellLabel("Cost")} className="text-right tabular-nums">
                      {row.cost === null ? <Withheld /> : inr(row.cost)}
                    </td>
                  )}
                  <td {...cellLabel("Status")}>
                    <Badge tone={row.status === "ACTIVE" ? "success" : "neutral"}>{row.status.charAt(0) + row.status.slice(1).toLowerCase()}</Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </ListPage>
  );
}
