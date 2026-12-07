import { TEAM_REPORT_SCOPE_LABEL } from "@/server/admin/team-report-scope";
import type { Metadata } from "next";
import { OriginLink } from "@/features/ui/OriginLink";
import { Breadcrumbs } from "@/features/ui/Display";
import { notFound } from "next/navigation";
import { PageHeader } from "@/features/shell/PageHeader";
import { UserForm } from "@/features/admin/UserForm";
import { UserCommands } from "@/features/admin/UserCommands";
import { loadUserFormOptions } from "@/features/admin/user-options";
import { requireArea } from "@/server/authorization/guards";
import { checkCanEdit, checkModuleChange } from "@/server/admin/user-rules";
import { MODULE_LABEL } from "@/server/modules/modules";
import { MODE_LABEL } from "@/server/ai/chat-access";
import { getUserForAdmin } from "@/lib/db/repositories/admin-users.repository";
import { formatIndiaTime } from "@/server/notifications/security-messages";
import { HandoverForm } from "@/features/admin/HandoverForm";
import { TryAsButton } from "@/features/admin/TryAsButton";
import { canTryAs } from "@/server/auth/try-as";
import { DelegationForm } from "@/features/requests/DelegationForms";
import { delegateRequiredFor, earliestDelegationDay } from "@/server/approvals/collab";
import { DelegationList } from "@/features/requests/DelegationList";
import { countPendingTasks } from "@/server/approvals/service";
import { indiaToday, listDelegationsInvolving } from "@/lib/db/repositories/collab.repository";
import { pendingCountsByApprover } from "@/lib/db/repositories/workload.repository";
import { suggestHandover } from "@/server/workload/summary";

// WEB-05 (v1.10.0): a plain, non-confidential browser title.
export const metadata: Metadata = { title: "User" };

export default async function UserDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ created?: string; invite?: string }> }) {
  const { user: actor } = await requireArea("admin");
  const { id } = await params;
  if (!/^\d+$/.test(id)) notFound();
  const user = await getUserForAdmin(Number(id));
  if (!user) notFound();
  const query = await searchParams;
  const created = query.created === "1";
  const target = { id: user.id, roles: user.roles, active: user.active, isBreakGlass: user.isBreakGlass };
  const canEdit = checkCanEdit(actor, target).ok;
  // D-168: modules have their own rule (not your own; another IT Admin's: Super Admin only).
  const moduleRule = checkModuleChange(actor, target);
  const moduleLock = moduleRule.ok ? null : moduleRule.message;
  // v1.111.0 (D-648): the delegate picker follows the person being set away, not IT.
  const [options, pending, delegations, today, needsDelegate] = await Promise.all([
    loadUserFormOptions(user.id, user.reportingManagerId),
    countPendingTasks(user.id),
    listDelegationsInvolving(user.id),
    indiaToday(),
    delegateRequiredFor(user.id),
  ]);

  return (
    <>
      <Breadcrumbs
        items={[{ href: "/admin", label: "Admin" }, { href: "/admin/users", label: "Users & roles" }, { label: user.name }]}
        // v1.89.0 (NAV-03, D-419): back to the list with the search and sort it was left with;
        // D-423 (UIQA-CON-11): on the breadcrumb's line, as on every detail page.
        back={
          <OriginLink href="/admin/users" className="link text-label" testId="all-link">
            ← All users
          </OriginLink>
        }
      />
      <PageHeader title={user.name} meta={`${user.loginId} · ${user.email}`}>
        {canTryAs(actor, target).ok && <TryAsButton userId={user.id} />}
      </PageHeader>
      {created && (
        <p role="status" className="mb-4 rounded-md bg-success-50 px-3 py-2 text-label text-success-600">
          User created.
          {query.invite === "queued"
            ? ` A welcome email is on its way to ${user.email}.`
            : query.invite === "sent"
            ? ` Invitation emailed to ${user.email}.`
            : query.invite === "failed"
              ? null
              : user.signInMethod !== "GOOGLE"
                ? " Use Re-invite to email their User ID and a set-password link."
                : " They can now sign in with Google. Use Re-invite to email them."}
        </p>
      )}
      {created && query.invite === "failed" && (
        <p role="alert" className="mb-4 rounded-md border border-danger-200 bg-danger-50 px-3 py-2 text-label text-danger-600" data-testid="invite-failed">
          The invitation email couldn&apos;t be sent{user.signInMethod !== "GOOGLE" && !user.whatsappNumber ? " (add a WhatsApp number first: setting a password needs a code on WhatsApp)" : " (check the email settings in Super Admin)"}. Use Re-invite when it&apos;s fixed.
        </p>
      )}
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
        <UserForm
          mode="edit"
          values={{
            id: user.id,
            loginId: user.loginId,
            name: user.name,
            email: user.email,
            whatsappNumber: user.whatsappNumber,
            departmentId: user.departmentId,
            designationId: user.designationId,
            reportingManagerId: user.reportingManagerId,
            signInMethod: user.signInMethod,
            roles: user.roles,
            modules: user.modules,
            chatModes: user.chatModes,
            salesforceScope: user.salesforceScope,
            teamReportScope: user.teamReportScope,
          }}
          moduleLock={moduleLock}
          {...options}
          canGrantSuperAdmin={actor.roles.includes("SUPER_ADMIN")}
          readOnly={!canEdit}
        />
        <div className="space-y-6">
          <section className="card px-5 py-4 text-label">
            <h2 className="mb-3 font-semibold">Status</h2>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
              <dt className="text-ink-muted">Account</dt>
              <dd>
                {user.active ? "Active" : "Inactive"}
                {user.locked && <span className="badge ml-2 bg-danger-50 text-danger-600">Locked</span>}
              </dd>
              <dt className="text-ink-muted">Sign-in</dt>
              <dd>
                {[
                  user.signInMethod !== "PASSWORD" ? (user.googleLinked ? "Google (linked)" : "Google (links on first sign-in)") : null,
                  user.signInMethod !== "GOOGLE" ? (user.hasPassword ? "Password set" : "No password yet") : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </dd>
              <dt className="text-ink-muted">Modules</dt>
              <dd data-testid="user-modules">{user.roles.includes("SUPER_ADMIN") ? "All (Super Admin)" : user.modules.map((module) => MODULE_LABEL[module]).join(", ") || "None"}</dd>
              <dt className="text-ink-muted">Pico Bot</dt>
              <dd data-testid="user-chat-modes">{user.chatModes.map((chatMode) => MODE_LABEL[chatMode]).join(", ") || "None"}{user.salesforceScope !== "NONE" ? ` · Salesforce: ${user.salesforceScope === "OWN" ? "own records" : "all allowed"}` : ""}</dd>
              <dt className="text-ink-muted">Team reports</dt>
              <dd data-testid="user-team-report-scope">{TEAM_REPORT_SCOPE_LABEL[user.teamReportScope]}</dd>
              <dt className="text-ink-muted">Last sign-in</dt>
              <dd>{user.lastLoginAt ? formatIndiaTime(user.lastLoginAt) : "Never"}</dd>
              <dt className="text-ink-muted">Open sessions</dt>
              <dd>{user.openSessionCount}</dd>
              <dt className="text-ink-muted">Added</dt>
              <dd>{formatIndiaTime(user.createdAt)}</dd>
            </dl>
          </section>
          <UserCommands
            id={user.id}
            name={user.name}
            active={user.active}
            locked={user.locked}
            signInMethod={user.signInMethod}
            hasPassword={user.hasPassword}
            openSessionCount={user.openSessionCount}
            canEdit={canEdit && user.id !== actor.id}
          />
          {canEdit && (
            <section className="card">
              <HandoverForm
                id={user.id}
                name={user.name}
                pending={pending}
                people={options.managers}
                suggestions={pending > 0 ? suggestHandover(options.managers, await pendingCountsByApprover(), user.id) : []}
              />
            </section>
          )}
          {canEdit && user.active && (
            <section className="card">
              <h2 className="border-b border-line px-5 py-4 font-semibold">Out of office</h2>
              <DelegationList items={delegations} personId={user.id} canEnd={false} />
              <DelegationForm people={options.managers} today={today} earliest={earliestDelegationDay(today)} userId={user.id} needsDelegate={needsDelegate} />
            </section>
          )}
        </div>
      </div>
    </>
  );
}
