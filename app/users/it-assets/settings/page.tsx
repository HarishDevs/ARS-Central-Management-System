import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/features/shell/PageHeader";
import { Badge, Breadcrumbs } from "@/features/ui/Display";
import { OpsButton, OpsForm, type OpsField } from "@/features/assets/ops/OpsForm";
import { assetPage } from "@/server/assets/context";
import { CAPABILITY_LABEL, CAPABILITY_MATRIX, type AssetCapability } from "@/server/assets/permissions";
import { getAssetSettings, SETTING_RULES } from "@/server/assets/core";
import { assetRoleHolders, ROLE_LABEL, settingsAsText, ticketFormOptions } from "@/server/assets/settings";
import { APPROVAL_TYPES, approvalTypesStatus } from "@/server/assets/approvals";
import { saveAssetSettingsAction, saveAssetTypeResumptionAction, setUpApprovalTypesAction } from "@/app/users/it-assets/actions-ops";
import { ApprovalTypeResumptionForm } from "@/features/admin/ApprovalTypeResumptionForm";
import { RESUMPTION_LABEL } from "@/lib/approvals/resumption";

export const metadata: Metadata = { title: "IT Assets settings" };
export const dynamic = "force-dynamic";

// v1.128.0 (spec §4 module 30): IT Assets settings (validated, audited with
// before/after), the five approval types the module raises, and a read-only
// view of who holds which IT Assets role and what each role may do.
export default async function Page() {
  await assetPage("manage_settings");
  const [settings, ticketForms, approvals, holders] = await Promise.all([getAssetSettings(), ticketFormOptions(), approvalTypesStatus(), assetRoleHolders()]);
  const text = settingsAsText(settings);
  const fields: OpsField[] = [
    { kind: "text", name: "idFormat", label: SETTING_RULES.idFormat.label, value: text.idFormat, mono: true, maxLength: 40, wide: true, hint: "Changing it affects new Asset IDs only; existing IDs never change." },
    { kind: "number", name: "fyStartMonth", label: SETTING_RULES.fyStartMonth.label, value: text.fyStartMonth, inputMode: "numeric" },
    { kind: "number", name: "warrantyAlertDays", label: SETTING_RULES.warrantyAlertDays.label, value: text.warrantyAlertDays, inputMode: "numeric" },
    { kind: "number", name: "amcAlertDays", label: SETTING_RULES.amcAlertDays.label, value: text.amcAlertDays, inputMode: "numeric" },
    { kind: "number", name: "licenseAlertDays", label: SETTING_RULES.licenseAlertDays.label, value: text.licenseAlertDays, inputMode: "numeric" },
    { kind: "number", name: "maintenanceOverdueDays", label: SETTING_RULES.maintenanceOverdueDays.label, value: text.maintenanceOverdueDays, inputMode: "numeric" },
    {
      kind: "select",
      name: "maintenanceTicketTypeId",
      label: SETTING_RULES.maintenanceTicketTypeId.label,
      value: text.maintenanceTicketTypeId,
      empty: "No ticket (maintenance records only)",
      options: ticketForms.map((form) => ({ value: String(form.id), label: form.name })),
      hint: "Only published ticket forms are listed. The form needs a coordinator, or tickets can't be raised (the record is still kept).",
      wide: true,
    },
    { kind: "checkbox", name: "offlineScanning", label: SETTING_RULES.offlineScanning.label, checked: settings.offlineScanning, wide: true },
    { kind: "textarea", name: "handoverTerms", label: SETTING_RULES.handoverTerms.label, value: text.handoverTerms, maxLength: 500, wide: true },
  ];
  const capabilities = Object.keys(CAPABILITY_MATRIX) as AssetCapability[];
  const roles = Object.keys(ROLE_LABEL) as (keyof typeof ROLE_LABEL)[];
  const missing = approvals.filter((item) => !item.workflowId).length;
  return (
    <div className="space-y-6">
      <Breadcrumbs items={[{ href: "/users/it-assets", label: "IT Assets" }, { label: "Settings" }]} />
      <PageHeader title="IT Assets settings" description="Asset ID format, alerts, the repair ticket form, approvals and who may do what." />
      <section className="card space-y-3 px-4 py-4" aria-labelledby="settings-h">
        <h2 id="settings-h" className="text-body font-semibold">
          Settings
        </h2>
        <OpsForm action={saveAssetSettingsAction} fields={fields} submitLabel="Save settings" testId="asset-settings" />
      </section>

      <section className="card space-y-3 px-4 py-4" aria-labelledby="approvals-h" data-testid="approval-types">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="approvals-h" className="text-body font-semibold">
            Approval types
          </h2>
          {missing > 0 && <OpsButton action={setUpApprovalTypesAction} values={{}} label={`Set up approval types (${missing} missing)`} secondary={false} testId="setup-approval-types" />}
        </div>
        <p className="text-label text-ink-muted">
          Transfers, retirements, write-offs, disposals and depreciation periods go through these approval types. Each is created with the default route below; the routes are listed in{" "}
          <Link href="/admin/setup/doa" className="link">
            Admin → Delegation of authority
          </Link>
          .
        </p>
        <ul className="divide-y divide-line">
          {approvals.map((item) => (
            <li key={item.kind} className="flex flex-wrap items-center gap-2 py-2 text-label">
              <span className="font-medium">{item.name}</span>
              <span className="font-mono text-caption text-ink-muted">{item.code}</span>
              <span className="text-ink-muted">Default route: {APPROVAL_TYPES[item.kind].route.map((step) => step.label).join(" → ")}</span>
              <span className="ml-auto">{item.workflowId ? <Badge tone="success">Set up</Badge> : <Badge tone="warning">Not set up</Badge>}</span>
              {/* v1.132.0 (D-861): the type's Approval resumption behaviour. */}
              {item.workflowId && (
                <details className="w-full" data-testid={`resumption-${item.kind}`}>
                  <summary className="cursor-pointer text-caption text-ink-muted">After changes are requested: {RESUMPTION_LABEL[item.resubmitPolicy]}</summary>
                  <div className="mt-2">
                    <ApprovalTypeResumptionForm action={saveAssetTypeResumptionAction} hidden={{ kind: item.kind }} value={item.resubmitPolicy} idPrefix={`resumption-${item.kind}`} testId={`resumption-form-${item.kind}`} />
                  </div>
                </details>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section className="card space-y-3 px-4 py-4" aria-labelledby="roles-h">
        <h2 id="roles-h" className="text-body font-semibold">
          Who has which IT Assets role
        </h2>
        <p className="text-label text-ink-muted">Roles are assigned by a Super Admin in Admin → Users. Everyone else sees only their own assets and their team&apos;s.</p>
        {holders.length === 0 ? (
          <p className="text-label text-ink-muted">Nobody holds an IT Assets role yet.</p>
        ) : (
          <ul className="divide-y divide-line" data-testid="role-holders">
            {holders.map((holder) => (
              <li key={holder.userId} className="flex flex-wrap items-center gap-2 py-2 text-label">
                <span className="font-medium">{holder.name}</span>
                <span className="text-ink-muted">
                  {holder.loginId}
                  {holder.departmentName ? ` · ${holder.departmentName}` : ""}
                </span>
                {!holder.active && <Badge>Inactive</Badge>}
                <span className="flex flex-wrap gap-1 sm:ml-auto">
                  {holder.roles.map((role) => (
                    <Badge key={role} tone="primary">
                      {ROLE_LABEL[role]}
                    </Badge>
                  ))}
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className="overflow-x-auto">
          <table className="data-table">
            <caption className="sr-only">What each role may do</caption>
            <thead>
              <tr>
                <th scope="col">May</th>
                {roles.map((role) => (
                  <th key={role} scope="col" className="text-center">
                    {ROLE_LABEL[role]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {capabilities.map((capability) => (
                <tr key={capability}>
                  <th scope="row" className="text-left font-normal">
                    {CAPABILITY_LABEL[capability]}
                  </th>
                  {roles.map((role) => (
                    <td key={role} className="text-center">
                      {(CAPABILITY_MATRIX[capability] as readonly string[]).includes(role) ? <span aria-label="Yes">✓</span> : <span className="text-ink-faint" aria-label="No">–</span>}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
