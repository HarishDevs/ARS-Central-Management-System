import { DEFAULT_TEAM_REPORT_SCOPE } from "@/server/admin/team-report-scope";
import type { Metadata } from "next";
import { DEFAULT_MODULES } from "@/server/modules/modules";
import { DEFAULT_CHAT_MODES } from "@/server/ai/chat-access";
import { OriginLink } from "@/features/ui/OriginLink";
import { PageHeader } from "@/features/shell/PageHeader";
import { Breadcrumbs } from "@/features/ui/Display";
import { UserForm } from "@/features/admin/UserForm";
import { loadUserFormOptions } from "@/features/admin/user-options";
import { requireArea } from "@/server/authorization/guards";

// WEB-05 (v1.10.0): a plain, non-confidential browser title.
export const metadata: Metadata = { title: "New user" };

export default async function NewUserPage() {
  const { user } = await requireArea("admin");
  const options = await loadUserFormOptions();
  return (
    <>
      <Breadcrumbs
        items={[{ href: "/admin", label: "Admin" }, { href: "/admin/users", label: "Users & roles" }, { label: "New user" }]}
        // v1.89.0 (NAV-03, D-419): back to the list with the search and sort it was left with;
        // D-423 (UIQA-CON-11): on the breadcrumb's line, as on every detail page.
        back={
          <OriginLink href="/admin/users" className="link text-label" testId="all-link">
            ← All users
          </OriginLink>
        }
      />
      <PageHeader title="New user" description="Password users then get a set-password link by email from their user page." />
      <div className="max-w-3xl">
        <UserForm
          mode="create"
          values={{ loginId: "", name: "", email: "", whatsappNumber: null, departmentId: null, designationId: null, reportingManagerId: null, signInMethod: "GOOGLE", roles: ["USER"], modules: [...DEFAULT_MODULES], chatModes: [...DEFAULT_CHAT_MODES], salesforceScope: "NONE", teamReportScope: DEFAULT_TEAM_REPORT_SCOPE }}
          {...options}
          canGrantSuperAdmin={user.roles.includes("SUPER_ADMIN")}
          readOnly={false}
        />
      </div>
    </>
  );
}
