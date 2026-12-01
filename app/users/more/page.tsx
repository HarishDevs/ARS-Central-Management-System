import { formatDate } from "@/lib/format/date";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { projectTemplatesHref } from "@/features/shell/nav-routes";
import {
  BarChart3,
  Briefcase,
  Columns3,
  Ticket,
  Bell,
  BellRing,
  Eye,
  FileText,
  Palette,
  CalendarDays,
  ChevronRight,
  FileStack,
  FolderKanban,
  HelpCircle,
  KeyRound,
  Layers,
  type LucideIcon,
  MessagesSquare,
  Newspaper,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Smartphone,
  User,
  UserCog,
  UsersRound,
  CalendarClock,
} from "lucide-react";
import { requireArea } from "@/server/authorization/guards";
import { isHiddenHref, navAccess } from "@/server/authorization/page-access";
import { usersNav } from "@/features/shell/users-nav";
import { isMobileLayout } from "@/server/ui/layout-mode";
import { personProfile } from "@/lib/db/repositories/profile.repository";
import { photoUrl } from "@/server/profile/photo";
import { MoreSignOut } from "@/features/mobile/MoreSignOut";
import { getUserSetting } from "@/lib/db/repositories/user-settings.repository";
import { listDelegationsInvolving } from "@/lib/db/repositories/collab.repository";
import { THEME_SETTING, parseTheme } from "@/server/ui/theme";
import packageJson from "@/package.json";
import { defaultAvatar } from "@/features/ui/Avatar";

export const metadata: Metadata = { title: "More" };

// v1.43.0 (owner's mobile brief §2, §7): More holds everything that isn't
// one of the four main tabs, grouped, with the person's profile on top. Only
// pages the person can open are listed (the sidebar's own list and page
// access). On a computer the sidebar does this job, so the address opens Home.
type Entry = { href: string; label: string; icon: LucideIcon; hint?: string; value?: string };
const THEME_LABEL = { system: "System", light: "Light", dark: "Dark" } as const;

export default async function MorePage() {
  const { user } = await requireArea("users");
  if (!(await isMobileLayout())) redirect("/users");
  const [nav, access, profile, themeSetting, delegations] = await Promise.all([
    usersNav(user),
    navAccess(user),
    personProfile(user.id).catch(() => null),
    getUserSetting(user.id, THEME_SETTING).catch(() => null),
    listDelegationsInvolving(user.id).catch(() => []),
  ]);
  const theme = parseTheme(themeSetting);
  // v1.45.0: the Out of office tile says whether it is on (own cover only).
  const away = delegations.find((item) => item.userId === user.id && (item.state === "ACTIVE" || item.state === "UPCOMING")) ?? null;
  const has = (href: string) => nav.some((item) => item.href === href) && !isHiddenHref(href, access.hidden);
  const open = (href: string) => !isHiddenHref(href, access.hidden);
  const pick = (entries: (Entry | false)[]) => entries.filter((entry): entry is Entry => Boolean(entry));
  const groups: { title: string; entries: Entry[] }[] = [
    {
      title: "Work",
      entries: pick([
        has("/users/information") && { href: "/users/information", label: "Information", icon: Newspaper, hint: "Received, sent by me, new" },
        has("/users/meetings") && { href: "/users/meetings", label: "Meetings", icon: CalendarClock, hint: "Schedule, MOM, follow-ups" },
        // v1.72.1 (D-395): Tickets and Portfolios were missing on phones (only with the module, switch and page access).
        has("/users/tickets") && { href: "/users/tickets", label: "Tickets", icon: Ticket, hint: "New ticket, my tickets" },
        has("/users/tickets/board") && { href: "/users/tickets/board", label: "Coordinator board", icon: Columns3 },
        has("/users/work/projects") && { href: "/users/work/projects", label: "Projects", icon: FolderKanban },
        has("/users/work/portfolios") && { href: "/users/work/portfolios", label: "Portfolios", icon: Briefcase },
        has("/users/work/periodic") && { href: "/users/work/periodic", label: "Periodic tasks", icon: RefreshCw },
        // v1.91.0 (D-433): Collaborating is common to every module, beside Calendar.
        has("/users/collaborating") && { href: "/users/collaborating", label: "Collaborating", icon: UsersRound, hint: "Requests and tasks you were added to" },
        has("/users/calendar") && { href: "/users/calendar", label: "Calendar", icon: CalendarDays },
      ]),
    },
    {
      title: "Intelligence",
      entries: pick([
        has("/users/ai/assistant") && { href: "/users/ai/assistant", label: "AI Assistant", icon: MessagesSquare },
        // v1.101.0 (D-534): the sidebar lists each Analytics module; More keeps one Analytics entry.
        nav.some((item) => item.href.startsWith("/users/analytics/")) && !isHiddenHref("/users/analytics", access.hidden) && { href: "/users/analytics", label: "Analytics", icon: BarChart3 },
      ]),
    },
    {
      title: "Tools",
      entries: pick([
        open("/users/search") && { href: "/users/search", label: "Search", icon: Search },
        has("/users/new") && { href: "/users/new", label: "Approval templates", icon: FileStack },
        // v1.72.1 (D-395): one "Project templates" destination (the gallery when "pm_extras" is on).
        has("/users/work/projects") && { href: projectTemplatesHref(has("/users/work/templates")), label: "Project templates", icon: Layers },
        has("/users/information/sent") && { href: "/users/information/sent", label: "Information sent by me", icon: Send },
      ]),
    },
    {
      title: "Settings",
      entries: pick([
        open("/users/profile") && { href: "/users/profile", label: "Profile & photo", icon: User },
        open("/users/notifications/settings") && { href: "/users/notifications/settings", label: "Notifications", icon: Bell },
        open("/users/profile/devices") && { href: "/users/profile/devices", label: "Push notifications", icon: Smartphone, hint: "Install the app, phone notifications" },
        open("/users/profile") && { href: "/users/profile", label: "Colour mode", icon: Palette, value: THEME_LABEL[theme] },
        open("/users/security") && { href: "/users/security", label: "Sign-in & devices", icon: KeyRound },
      ]),
    },
    {
      title: "Support",
      entries: pick([
        open("/users/help") && { href: "/users/help", label: "Help centre", icon: HelpCircle },
        { href: "/terms", label: "Terms of use", icon: FileText },
        { href: "/privacy", label: "Privacy policy", icon: Eye },
      ]),
    },
    {
      title: "Spaces",
      entries: pick([
        (user.roles.includes("IT_ADMIN") || user.roles.includes("SUPER_ADMIN")) && { href: "/admin", label: "Admin space", icon: UserCog },
        user.roles.includes("SUPER_ADMIN") && { href: "/superadmin", label: "Super Admin space", icon: ShieldCheck },
      ]),
    },
  ].filter((group) => group.entries.length > 0);
  const photo = photoUrl(user.id, profile?.photoUpdatedAt);

  // v1.45.0 (owner's Asana Account screen): photo, name and email in the
  // middle; Out of office and Notifications as two tiles; then flat groups.
  return (
    <div className="pb-6" data-testid="mobile-more">
      <h1 className="sr-only">More</h1>
      <Link href="/users/profile" className="flex flex-col items-center gap-2 pt-2 text-center" data-testid="more-profile">
        {photo ? (
          // eslint-disable-next-line @next/next/no-img-element -- the person's own photo (private, cached by version)
          <img src={photo} alt="" className="h-24 w-24 rounded-full object-cover" />
        ) : (
          // v1.49.0 (owner): the brand's circular icon (blue for approvers, white for users) until a photo is uploaded.
          // eslint-disable-next-line @next/next/no-img-element -- static brand image
          <img src={defaultAvatar(Boolean(profile?.isApprover))} alt="" className="h-24 w-24 rounded-full object-cover ring-1 ring-line" data-testid="more-default-photo" />
        )}
        <span className="flex items-center gap-1 text-[length:calc(22px*var(--text-scale,1))] font-semibold">
          {user.name}
          <ChevronRight aria-hidden="true" className="h-5 w-5 text-ink-muted" />
        </span>
        <span className="text-[length:calc(14px*var(--text-scale,1))] text-ink-muted">{user.email}</span>
        {(profile?.designationName || profile?.departmentName) && <span className="text-[length:calc(13px*var(--text-scale,1))] text-ink-muted">{[profile?.designationName, profile?.departmentName].filter(Boolean).join(" · ")}</span>}
      </Link>
      <div className="mt-5 grid grid-cols-2 gap-3">
        {open("/users/delegation") && (
          <Link href="/users/delegation" className="mob-card flex min-h-[96px] flex-col items-center justify-center gap-1.5 p-3 text-center" data-testid="more-away">
            <CalendarDays aria-hidden="true" className="h-6 w-6 text-ink-muted" />
            <span className="text-[length:calc(15px*var(--text-scale,1))] font-medium">Out of office</span>
            <span className="text-[length:calc(12px*var(--text-scale,1))] text-ink-muted">{away ? `${away.state === "ACTIVE" ? "On" : "From " + dayText(away.startsOn)} until ${dayText(away.endsOn)}` : "Off"}</span>
          </Link>
        )}
        {open("/users/notifications/settings") && (
          <Link href="/users/notifications/settings" className="mob-card flex min-h-[96px] flex-col items-center justify-center gap-1.5 p-3 text-center">
            <BellRing aria-hidden="true" className="h-6 w-6 text-ink-muted" />
            <span className="text-[length:calc(15px*var(--text-scale,1))] font-medium">Notifications</span>
            <span className="text-[length:calc(12px*var(--text-scale,1))] text-ink-muted">Email, WhatsApp, phone</span>
          </Link>
        )}
      </div>
      {groups.map((group) => (
        <section key={group.title} aria-label={group.title} className="-mx-4 mt-5 border-t-8 border-[color:var(--m-bg)]">
          <h2 className="px-4 pb-1 pt-4 text-[length:calc(14px*var(--text-scale,1))] text-ink-muted">{group.title}</h2>
          <ul>
            {group.entries.map((entry) => (
              <li key={`${entry.href}-${entry.label}`}>
                <Link href={entry.href} className="flex min-h-[56px] items-center gap-4 px-4 py-2 hover:bg-surface-muted">
                  <entry.icon aria-hidden="true" className="h-[22px] w-[22px] shrink-0 text-ink-muted" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[length:calc(16px*var(--text-scale,1))]">{entry.label}</span>
                    {entry.hint && <span className="block truncate text-[length:calc(12px*var(--text-scale,1))] text-ink-muted">{entry.hint}</span>}
                  </span>
                  {entry.value && <span className="text-[length:calc(14px*var(--text-scale,1))] text-ink-muted">{entry.value}</span>}
                  <ChevronRight aria-hidden="true" className="h-5 w-5 text-ink-faint" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ))}
      <div className="-mx-4 mt-5 border-t-8 border-[color:var(--m-bg)]">
        <MoreSignOut />
        <p className="flex min-h-[52px] items-center gap-4 px-4 text-[length:calc(16px*var(--text-scale,1))]" data-testid="more-version">
          <Smartphone aria-hidden="true" className="h-[22px] w-[22px] text-ink-muted" />
          <span className="flex-1">App version</span>
          <span className="text-[length:calc(14px*var(--text-scale,1))] tabular-nums text-ink-muted">{packageJson.version}</span>
        </p>
      </div>
    </div>
  );
}

const dayText = (ymd: string) => formatDate(ymd, { year: "never" });
