import { LibraryBig, Trash2, Laptop, Mic, Briefcase, Ticket, TicketPlus, Tags, LayoutDashboard as TicketBoard, Columns3 as CoordinatorBoard, AlarmClock, FolderPlus, BookOpenCheck, ChartNoAxesCombined, Sheet, Cloud, Plug, CheckCheck, ChartLine, Archive, FileBarChart, BarChart3, Bot, BellRing, Building2, CalendarDays, ClipboardCheck, FileClock, FilePlus2, FileSearch, FileText, Gauge, HelpCircle, History, CalendarOff, Home, Inbox, KeyRound, LayoutDashboard, ListChecks, MessageSquareText, Scale, Send, Settings, ShieldCheck, Upload, User, UserCog, Users, UsersRound, ListTodo, ClipboardList, Megaphone, MailPlus, Network, Newspaper, Sparkles, MessagesSquare, Database, DatabaseBackup, FileChartColumn, Folder, Files, RefreshCw, Layers, FilePenLine, FileCheck2, CalendarClock, CalendarPlus, CalendarCog, type LucideIcon, Undo2, Activity, Mail, MessageCircle, Smartphone, Lock, ToggleRight, AlertOctagon, ScrollText } from "lucide-react";

// UI-04: one icon per navigation entry. The label always stays beside it.
const ICONS: Record<string, LucideIcon> = {
  "/users": Home,
  // v1.131.0: Template Hub (My Department is /users/template-hub/departments/<id>: see NavIcon).
  "/users/template-hub": LibraryBig,
  "/users/template-hub/mine": FolderPlus,
  "/users/template-hub/recycle-bin": Trash2,
  "/users/template-hub/activity": History,
  "/users/template-hub/department-pcs": UserCog,
  "/users/queue": Inbox,
  "/users/requests": FileText,
  "/users/new": Files,
  "/users/custom": FilePlus2,
  "/users/search": FileSearch,
  "/users/calendar": CalendarDays,
  "/users/collaborating": UsersRound,
  "/users/approved": FileCheck2,
  "/users/approved-by-me": CheckCheck,
  "/users/queue/sent-back": Undo2, // v1.59.1
  "/users/help": HelpCircle,
  "/users/profile": User,
  // v1.9.0: Task and Information modules
  "/users/tasks": ListTodo,
  "/users/tasks/assigned": Send,
  "/users/tasks/team": Network,
  "/users/tasks/new": FilePenLine,
  // D-215: Task & Project Management
  "/users/work": Home,
  "/users/work/my-tasks": ListChecks,
  "/users/work/projects": Folder,
  "/users/work/search": FileSearch,
  "/users/work/periodic": RefreshCw,
  "/users/work/inbox": Inbox,
  "/users/inbox": Inbox,
  "/users/overdue": AlarmClock, // v1.110.0
  "/users/work/projects/new": FolderPlus,
  "/users/work/projects?show=templates": Layers,
  "/users/work/templates": Layers, // v1.70.0 gallery (v1.72.1: had no icon)
  "/users/work/portfolios": Briefcase, // v1.69.0 (D-382)
  "/users/information": FileText,
  "/users/information/sent": Send,
  "/users/information/new": MailPlus,
  // v1.55.0 (D-326): the Ticketing System.
  "/users/tickets/new": TicketPlus,
  "/users/tickets": Ticket,
  "/users/tickets/board": CoordinatorBoard, // v1.57.1 (D-337)
  "/users/tickets/dashboards": TicketBoard,
  // v1.51.0 (D-300): Meeting Management
  "/users/meetings": CalendarClock,
  "/users/meetings/new": CalendarPlus,
  "/users/meetings/follow-ups": ListChecks,
  "/users/meetings/dashboard": BarChart3,
  "/admin/setup/meetings": CalendarCog,
  // D-168: the AI module
  "/users/ai": Sparkles,
  "/users/ai/assistant": MessagesSquare,
  "/superadmin/connections/ai": Sparkles,
  "/admin/setup/ai-rules": BookOpenCheck,
  // v1.129.0 (D-801): voice dictation.
  "/admin/setup/voice-dictation": Mic,
  "/admin/setup/reminders": AlarmClock,
  "/admin/insights/ai": ChartNoAxesCombined,
  "/admin/records/requests": Sheet,
  "/admin/records/tasks": ListTodo,
  "/admin/records/information": Newspaper,
  "/superadmin/connections/salesforce": Cloud,
  // D-180: AI Details (Super Admin)
  "/superadmin/connections/ai/data-sources": Database,
  "/superadmin/monitoring/ai-reports": FileChartColumn,
  "/superadmin/monitoring/ai-history": History,
  "/admin/setup/task-types": ClipboardList,
  "/admin/setup/task-settings": CalendarOff,
  "/admin/setup/information-types": Megaphone,
  "/admin/setup/ticket-forms": Ticket,
  "/admin/setup/ticket-categories": Tags,
  "/admin": LayoutDashboard,
  "/admin/insights": BarChart3,
  "/admin/insights/dashboards": Gauge,
  "/admin/insights/analytics": ChartLine,
  "/admin/insights/workload": ClipboardCheck,
  "/admin/insights/workload/reassign": Send, // v1.72.1 (D-395): was the old /admin/reassign address
  "/admin/setup/groups": Users,
  "/admin/setup/doa": Scale,
  "/admin/setup/budgets": Building2,
  "/admin/records/tickets": Ticket,
  "/admin/records/meetings": CalendarClock,
  "/admin/setup": Settings,
  "/users/analytics": BarChart3,
  // v1.101.0 (D-534): the Analytics modules.
  "/users/analytics/executive": LayoutDashboard,
  "/users/analytics/approvals": FileCheck2,
  "/users/analytics/tasks": ListTodo,
  "/users/analytics/information": Megaphone,
  "/users/analytics/meetings": CalendarClock,
  "/users/analytics/tickets": Ticket,
  "/users/analytics/people": UsersRound,
  "/users/analytics/sla": Gauge,
  "/users/analytics/trends": ChartLine,
  "/users/analytics/reports": FileBarChart, // v1.108.0 (D-620)
  "/users/analytics/quality": ShieldCheck,
  "/users/reports": FileBarChart,
  "/users/analytics?scope=ORGANISATION": ChartLine,
  "/admin/insights/reports": FileBarChart,
  "/admin/setup/custom-approval": ListChecks,
  "/superadmin/security/pages": ShieldCheck,
  "/admin/calendar": CalendarDays,
  "/admin/users": UserCog,
  "/admin/organisation": Building2,
  "/superadmin": Activity, // v1.84.0 (D-411): the Health console
  "/superadmin/connections/email": Mail,
  "/superadmin/connections/whatsapp": MessageCircle,
  "/superadmin/connections/push": Smartphone,
  "/superadmin/security/sign-in": Lock,
  "/superadmin/security/general": Settings,
  "/superadmin/security/features": ToggleRight,
  "/superadmin/data/danger-zone": AlertOctagon,
  "/superadmin/connections/google": Plug,
  "/superadmin/connections/whatsapp/templates": MessageSquareText,
  "/superadmin/data/danger-zone/requests": FileClock,
  "/superadmin/data/import": Upload,
  "/superadmin/data/danger-zone/demo": Users,
  "/superadmin/monitoring/deliveries": BellRing,
  "/superadmin/monitoring/jobs": Bot,
  "/superadmin/data/retention": Archive,
  "/superadmin/data/backup": DatabaseBackup,
  "/superadmin/monitoring/audit": ScrollText,
  "/superadmin/security/sign-in-history": KeyRound,
};

// v1.9.2: the collapsible groups of the user sidebar.
const SECTION_ICONS: Record<string, LucideIcon> = { "My Approvals": ClipboardCheck, Tasks: ListTodo, Projects: Folder /* v1.89.0 (D-421): the rail showed the Projects group without an icon */, "Tasks & projects": ListTodo, Information: Newspaper, Meetings: CalendarClock, Tickets: Ticket, "IT Assets": Laptop /* v1.128.0 */, "Template Hub": LibraryBig /* v1.131.0 */, AI: Sparkles, "AI Assistant": MessagesSquare, "AI Details": Sparkles,
  // v1.89.0 (D-421): the Admin and Super Admin groups in the folded rail (tablets now start folded) had no icon.
  Overview: LayoutDashboard, "People & organisation": UsersRound, "Set-up": Settings, Records: FileSearch, Insights: ChartLine, Connections: Plug, "Security & access": ShieldCheck, Monitoring: Activity, Data: Database, Health: Gauge };

export function SectionIcon({ section, className = "h-4 w-4" }: { section: string; className?: string }) {
  const Icon = SECTION_ICONS[section];
  return Icon ? <Icon aria-hidden="true" className={`shrink-0 ${className}`} /> : null;
}

// v1.42.0 brand: the entry icons are ARS Blue (nav-icon, globals.css).
export function NavIcon({ href, className = "h-4 w-4" }: { href: string; className?: string }) {
  // v1.131.0: "My Department" carries the person's department id.
  const Icon = ICONS[href] ?? (/^\/users\/template-hub\/departments\/\d+$/.test(href) ? Building2 : undefined);
  return Icon ? <Icon aria-hidden="true" strokeWidth={1.9} className={`nav-icon shrink-0 ${className}`} /> : null;
}
