// v1.14.0 (D-167, owner): the onboarding tour for the user space. Each step
// opens its page (`path`) and points at one part of it (`target`, a CSS
// selector); without a target, or when the part isn't on screen (e.g. the
// sidebar on a phone), the card shows in the middle. Steps whose page is
// hidden from the person (page access) are left out.
export interface TourStep {
  id: string;
  section: "Start" | "Approvals" | "Tasks" | "Calendar" | "Everyday";
  // D-249 (owner: "the tour includes all the features built new"): v1.40.0
  // covers Home, the Inbox, Create, Tasks & projects, the Draft task, the
  // header search, Profile → Notifications and the Classic view.
  title: string;
  intro: string;
  points: string[];
  path?: string;
  target?: string;
}

const HEADER = '[data-tour="page-header"]';

export const TOUR_STEPS: readonly TourStep[] = [
  {
    id: "welcome",
    section: "Start",
    title: "Welcome to ARS CMS",
    intro: "This is where ARS raises requests, approves them, runs tasks and projects, shares notices and keeps dates in one calendar. The tour takes about three minutes.",
    points: ["Next and Back move through the steps; each one opens the page it talks about.", "Skip ends the tour at any time. You can take it again from Help or your account menu."],
  },
  {
    id: "overview",
    section: "Start",
    title: "Home: what needs you first",
    intro: "Your home page. Start here every day.",
    points: [
      "The tiles count what's waiting for you, what's overdue, your open requests and changes asked of you. Click one to open the list.",
      "Drafts you haven't submitted are listed here, so you can carry on where you left off.",
      "At the top, switch between Approvals and Task Management (My Work: your tasks for a period, projects, latest updates and weekly workload). Approvers start on Approvals, everyone else on Task Management.",
      "On Task Management, Customise arranges your widgets (move, width, remove, add) and the Private notepad keeps notes only you see.",
    ],
    path: "/users",
    // D-265: approvers see the approval cards, everyone else My Work's.
    target: '[data-tour="overview-tiles"], [data-testid="work-kpis"], [data-testid="m-kpis"]',
  },
  {
    id: "inbox",
    section: "Start",
    title: "Inbox: every message in one place",
    intro: "Everything ARS tells you: approvals, tasks, information and system messages. The number beside Inbox is what you haven't read.",
    points: [
      "Open a message to go to what it's about. Bookmark what you'll come back to; Archive what's done.",
      "Filter by Approvals, Tasks, Information or System, or show only what you haven't read. Mark all as read can be undone.",
    ],
    path: "/users/inbox",
    target: HEADER,
  },
  {
    id: "create",
    section: "Start",
    title: "Create",
    intro: "One button for anything new: an approval request, a task, a project or a notice (what you're allowed to make).",
    points: ["It's at the top of the sidebar, on every page.", "Q opens a new task straight away when you're in Tasks & projects."],
    target: '[data-testid="create-menu"]',
  },
  {
    id: "new-request",
    section: "Approvals",
    title: "Raise a request",
    intro: "Approval templates holds the approval levels you saved, so a repeat request starts with the same approvers.",
    points: [
      "New request: fill in the details, then set who approves (every level starts as Specific people), then review: it names every approver.",
      "Save the levels of any request as a template: on the workflow step, or from a request you raised.",
      "Submit: the request gets a number and goes to its first approvers. You're told at each step.",
    ],
    path: "/users/new",
    // v1.91.3 (D-437): no visible title bar; the step points at the New request button's line.
    target: '[data-tour="page-actions"]',
  },
  {
    id: "custom",
    section: "Approvals",
    title: "New request: your own approvers",
    intro: "For anything that has no ready-made type: three steps, Request details, Approval workflow, Review & submit, with a summary beside them.",
    points: [
      "Your reporting manager is already the first approver; add as many levels as you need, one after another or in parallel.",
      "At each level pick the approvers (Manager and above) and whether any one of them or all of them must approve.",
      "Nobody can approve their own request. A finished request can be raised again with the same approvers.",
    ],
    path: "/users/custom",
    // v1.91.3 (D-437): no visible title bar; the step points at the Approval templates line.
    target: '[data-tour="page-actions"]',
  },
  {
    id: "queue",
    section: "Approvals",
    title: "Waiting for me: approve",
    intro: "Everything that needs your decision, oldest first, with how long it has waited.",
    points: [
      "Open a request and choose Approve, Reject, Ask for changes (back to the requester) or Put on hold (pauses the clock). Add a comment.",
      // v1.127.0 (D-765, D-766): the respond-by and the requester's task.
      "Ask for changes also asks for a Respond by date and time (prefilled: 2 working days at 6:00 pm); the requester gets a Make changes task due then.",
      // v1.114.0 (owner, 7 Dec 2026): every long text has the full formatting toolbar.
      "Comments, descriptions and remarks format like an email: fonts, colours, headings, lists, checklists, tables, links and pictures. They show formatted wherever they are read; WhatsApp gets the words only.",
      // v1.116.0 (D-683): three editor layouts; the rest of the options in More formatting (⋯).
      "In a comment box or the Discussion, Enter sends and Shift+Enter starts a new line; More formatting (⋯) holds every other option.",
      // v1.59.0/v1.59.1 (D-357, D-359): Change from the row; Sent back has its own page. (Bulk approval was removed in v1.54.7.)
      "Change on a row lets you correct the values or the levels after yours, with a reason; the requester and earlier approvers are told.",
      // v1.91.1 (D-435): the link on Waiting for me is gone; Sent back for changes is its own menu item.
      "What you send back for changes is on My Approvals → Sent back for changes until the requester resubmits it.",
      "A To do badge means a step to do rather than decide (for example raise a PO): open it and Mark as done.",
      // v1.96.0 (D-481): approvers manage a request's collaborators too.
      "As an approver (now, or after you decided) you can add and remove collaborators in the request's Collaborators card; it never changes who approves.",
      // v1.113.0 (D-655..D-657) → v1.115.0 (D-675): what waits at your end on Approval Management.
      "Approval Management (Classic view) shows what waits at your end: Pending, Hold and Changes requested, by department and priority, and by due date; every number opens those requests.",
    ],
    path: "/users/queue",
    // v1.91.1 (D-435): this page has no visible title bar; the step points at the list.
    target: "[data-list-page]",
  },
  {
    id: "my-requests",
    section: "Approvals",
    title: "My requests: follow what you raised",
    intro: "Raised by me and Shared with me, with a card per status (All, Open, Waiting, Sent back, On hold, Approved, Rejected, Withdrawn, Overdue, Archived).",
    points: [
      "Each row shows who it's waiting on and its progress; ⋮ has the row's actions. Search, Filter, Sort, Group and Columns are above the list.",
      "On a request, the journey shows where it is: the ARS van waits beside the level deciding now, with the request out for review; each approval stamps it and the van drives on to the flag.",
      "Changes required: edit and resubmit. You can withdraw a request before it finishes. On a request: comments, files, history and Download PDF.",
      // v1.113.0 (D-660, D-661): sent back and not answered = overdue for the requester.
      "Not answered within 2 working days of being sent back (IT can change the number), it is in your daily overdue report under Sent Back for Changes.",
      // v1.127.0 (D-765): the requester's "Make changes" task, closed by resubmitting.
      "Sent back to you, it is also a Make changes task in My Tasks, due at the approver's respond-by: make the changes in the task and Resubmit for approval, or resubmit on the request; either way the task closes by itself.",
      // v1.132.0 (D-861, D-864): where a resubmit goes, and the review cycle.
      "After you resubmit, it restarts from the first approver or resumes from the approver who asked, as set for its approval type (the Review cycle card on the request says which, with the round, resubmissions and every change request).",
      // v1.94.0 (D-456, D-457, D-458): what the Super Admin may do to a request shows on it.
      "Archived requests are read-only and listed under Archived. A change made by the Super Admin shows in the history as Changed by Super Admin, with the reason, and a request the Super Admin raised for you says Created by Super Admin on behalf of you.",
    ],
    path: "/users/requests",
    // v1.91.3 (D-437): this page has no visible title bar; the step points at the list.
    target: "[data-list-page]",
  },
  {
    id: "tasks",
    section: "Tasks",
    title: "Task Summary",
    intro: "Everything given to you, from every project, in your own sections (Overdue, Recently assigned, Today, Upcoming, Later).",
    points: [
      "Tick a task to complete it; click its name to open it beside the list (comments, files, subtasks, followers).",
      "List, Board and Calendar views, and your own tabs (+ adds one; its ⋯ menu renames, sets the default or removes it); Filter, Sort and Group like any list, then Save view. Periodic tasks repeat by themselves.",
      "The morning summary email lists what's due; switch it off here.",
      "Each tab shows the Summary window or All my open tasks (Show ▾), and saves itself. Group a tab by My sections for your own sections; Customise sets the rules that move tasks to Today and Upcoming each night. Title ▾ › Sync / export › CSV downloads the tab.",
      "Share lets chosen people open your Task Summary, read-only (your managers always can); the people button opens one shared with you or your team's. Customise › Fields picks the columns; Board and Calendar tabs keep their own filter and sort.",
      "+ adds a Dashboard, Files or Notes tab (your notes are private to you); someone who can't open your Task Summary can Request access, and you Grant or Decline it in Share.",
    ],
    path: "/users/work/my-tasks",
    target: "main h1",
  },
  {
    id: "new-task",
    section: "Tasks",
    title: "Give someone a task",
    intro: "Create → Task opens Create task: details on the left, settings (the dates: start, due, time and repeat in one picker; priority, collaborators) on the right.",
    points: [
      "Name it; it's for Myself, or choose Others (type part of a name). Pick a project if it belongs to one.",
      "In the description, type / for the menu, @ to mention someone (they follow the task), or paste a screenshot to attach it.",
      "The date picker sets the start and due dates, the time and a repeat (for anyone); the toolbar adds files, emoji and collaborators. They're told straight away.",
      "Create task ▾ has Create and add another, which keeps the window open for the next task. A task's ⋯ makes a follow-up task or a duplicate.",
      "A task given to you is yours to split: Add subtask and give the parts to others, or Delegate it to one or several people (one subtask each, or hand it over to one person; you stay as a collaborator).",
    ],
    path: "/users/work/my-tasks",
    target: '[data-testid="create-menu"]',
  },
  {
    id: "projects",
    section: "Tasks",
    title: "Projects",
    intro: "Group work into projects with sections, like a board.",
    points: [
      "All projects lists what you're in; New project sets one up step by step (or from a template).",
      "Each project has List, Board, Calendar, Timeline and Overview (status updates), and its own members and permissions.",
      "Every ▾ and ⋯ is a dropdown menu (arrow keys, Enter, Escape); Customize opens a panel with the project's automations, fields and forms.",
      "Star a project to keep it in the sidebar under Starred; a task opens beside the view, and completing or deleting one offers Undo.",
      "Add custom fields (Add field: text, number, select, date, people, formula, ID, timer and more) and filter, sort or group any view by them.",
      "Plan dates on the Timeline or a Gantt tab: drag bars (or use the arrow keys), link tasks as Blocked by / Blocking, and let dependent tasks move with them. A project's From and To dates give its working days and estimated hours; on the Gantt, Options › Show critical path marks the tasks that decide the end.",
      "Add a form (settings → Forms): people fill it in through its link or QR code, and each submission becomes a task in the section you choose.",
      "Add a Dashboard tab for charts of the project's tasks (View as table shows the figures), and a Workload tab to see who has too much work against their capacity.",
      "Add automations (settings → Automations): when something happens to a task, a rule moves it, changes fields, comments or tells people for you; check its Run log.",
      "Project owners can also start a rule from Salesforce (when the Super Admin has connected it): \"A Salesforce record matches conditions\" makes one task per matching record, read-only, and the task shows the record with Open in Salesforce.",
      "Portfolios group projects so you can follow their status and task progress together (List, Timeline, Progress, Dashboard); you only ever see the projects you already have access to.",
      "Save a project as a template (Project templates lists yours and the organisation's), Duplicate it with what to copy, import tasks from Excel or CSV, and add your tasks to your own calendar with a Calendar feed.",
      "Add a Files tab (every file on the project's tasks and messages), a Messages tab (conversations with everyone on the project) and a Page tab (the project's brief, with its version history); log time on a task in its Time section.",
    ],
    path: "/users/work/projects",
    target: HEADER,
  },
  {
    id: "information",
    section: "Tasks",
    title: "Information: notices",
    intro: "Circulars and notices from your organisation.",
    points: ["Information inbox: open a notice to read it. If it asks, press Acknowledge.", "With permission you can send one yourself from New information."],
    path: "/users/information",
    target: HEADER,
  },
  // v1.51.0 (D-300): Meeting Management.
  {
    id: "meetings",
    section: "Tasks",
    title: "Meetings",
    intro: "Schedule meetings, approve the points and MOM, and follow up every action.",
    points: [
      "The Coordinator adds the points and writes the MOM; only the Meeting Owner approves them.",
      "Approved action items become tasks; Follow-ups tracks them until they are confirmed done.",
    ],
    path: "/users/meetings",
    target: HEADER,
  },
  {
    id: "ai",
    section: "Tasks",
    title: "AI Assistant (if you have it)",
    intro: "Your business analyst: ask in plain words and get answers, dashboards and insights from your data.",
    points: [
      // v1.119.0 (D-694): the All modules chat.
      "It starts on All modules: one question can cover approvals, tasks, projects, tickets, meetings and the rest of what you can open, with record numbers linked and a Sources line.",
      "Your chats are listed under AI Assistant in the sidebar, with a search.",
      "It reads your data only; it can't approve, send or change anything.",
    ],
    path: "/users/ai/assistant",
    target: HEADER,
  },
  {
    id: "calendar",
    section: "Calendar",
    title: "Your calendar",
    intro: "Every date that matters to you, in one place.",
    points: [
      "Approvals due from you, your tasks' due dates, your meetings (with their join link), your requests' needed-by dates and information dates.",
      "Switch between Month, Week and Day, and filter by kind.",
      "Add your own entries (meetings, reminders); only you see them.",
    ],
    path: "/users/calendar",
    target: HEADER,
  },
  {
    id: "google-calendar",
    section: "Calendar",
    title: "Connect Google Calendar (optional)",
    intro: "See the same dates in your Google Calendar, and your Google events here.",
    points: [
      "Profile → Calendar → Connect Google Account, then tick both calendar boxes on Google's screen.",
      "Events are private and show only a reference. Nothing is ever approved or completed from Google.",
      "Disconnect whenever you like.",
    ],
    path: "/users/profile/calendar",
    target: 'section[aria-labelledby="gcal-title"]',
  },
  // v1.130.0 (D-820): the Dealer 360 step went with Dealer 360 (Salesforce now feeds project rules instead; see the Projects step).
  // v1.128.0 (D-772..D-790): IT Assets (only while its switch is on for the person: AppShell leaves the step out otherwise).
  {
    id: "it-assets",
    section: "Everyday",
    title: "IT Assets: what you hold",
    intro: "My assets lists the IT assets you hold now (laptop, phone, monitor, accessories), each with its Asset ID and its own QR code.",
    points: [
      "When IT gives you something it shows as Waiting for your acknowledgement: check it, then Acknowledge receipt. That is your digital receipt, with a handover PDF.",
      "Something wrong with an asset? Open it and Report a problem: IT is told and opens a repair.",
      "Scan a QR code opens an asset from its label with your phone's camera (the picture stays on your phone), or type the Asset ID.",
      "Managers also see My team's assets: everyone below them, at every level. The IT team, Finance and HR get the rest of IT Assets with their IT Assets role.",
    ],
    path: "/users/it-assets/mine",
    target: HEADER,
  },
  // v1.131.0 (D-840..D-851): Template Hub (only while its switch is on for the person: AppShell leaves the step out otherwise).
  {
    id: "template-hub",
    section: "Everyday",
    title: "Template Hub: your department's templates",
    intro: "Template Hub keeps your department's standard Word and PDF templates: leave and claim forms, checklists, letters.",
    points: [
      "My Department opens your department's templates: search, filter by type or category, and sort.",
      "Preview a PDF in your browser's viewer or a Word file on the page, then Download the original file, fill it in and hand it in the usual way.",
      "Department PCs and IT upload, replace and delete templates; deleted ones wait 30 days in the Recycle Bin.",
    ],
    path: "/users/template-hub",
    target: HEADER,
  },
  {
    id: "notifications",
    section: "Everyday",
    title: "The bell and your notifications",
    intro: "The bell shows the latest messages; click one to open it, or Read more for the Inbox.",
    points: [
      "Approvals waiting for you and security messages also come by email and WhatsApp.",
      "Profile → Notifications: choose, kind by kind, what reaches you in the app, by email and on WhatsApp, and pause them (Do not disturb).",
    ],
    target: '[data-tour="bell"]',
  },
  {
    id: "search",
    section: "Everyday",
    title: "Search everything",
    intro: "The search bar at the top (or Ctrl K) finds requests, tasks, projects, people, notices and pages.",
    points: ["Type a number, a name or a few words. Filters opens a full search; you can save a search and reuse it."],
    target: '[data-tour="search"]',
  },
  {
    id: "profile",
    section: "Everyday",
    title: "Your profile and view",
    intro: "Your account menu (your initials, top right) has Profile, the Inbox, Sign-in & devices, Out of office and Help.",
    points: [
      "Profile: add your photo and a few words about you; see what IT holds about you.",
      "View: Compact (this layout) or Classic (Tally-style screens with keyboard keys). ☰ folds the sidebar to icons.",
      // v1.129.0 (D-800, D-809): voice dictation in every text field.
      "Rather speak than type? Click any text box and press its microphone (or Ctrl+Shift+Space): your words go in at the cursor. Choose the language in the bar; Esc stops.",
    ],
    target: 'button[aria-label^="Account menu"]',
  },
  {
    id: "app-devices",
    section: "Everyday",
    title: "Install the app and get notifications",
    intro: "Profile → App & devices: install ARS CMS on your phone or computer, and turn on notifications on each device you use.",
    points: [
      "Alerts arrive even when the app is closed; tap one to open the record.",
      "On iPhone and iPad: Share → Add to Home Screen first, then turn notifications on in the installed app.",
      "On phones and the app you stay signed in until midnight.",
    ],
    path: "/users/profile/devices",
    target: HEADER,
  },
  {
    id: "out-of-office",
    section: "Everyday",
    title: "Going on leave",
    intro: "Out of office marks the days you're away; approvers also name someone to approve for them.",
    // v1.111.0 (D-648): no delegate field for someone who isn't an approver.
    points: ["They see what's already waiting and what comes in; both names are recorded.", "Not an approver? Just choose the dates: nobody needs to cover.", "End it early whenever you're back."],
    path: "/users/delegation",
    target: HEADER,
  },
  {
    // v1.101.0 (D-532..D-542, owner's Analytics redesign): the Analytics group and the common layout.
    id: "analytics",
    section: "Everyday",
    title: "Analytics: one page per module",
    intro: "Analytics in the sidebar is a group: Executive, Approvals, Tasks, Information, Meetings, Tickets, People & Departments, SLA & Compliance, Trends & Forecasts and Data Quality (the ones your access allows).",
    points: [
      "Choose whose numbers, the period and the filters, then Apply; Reset goes back to the defaults. Chips show the filters in use.",
      "My team is you and everyone below you in the reporting line, at every level, in every module; with nobody reporting to you it shows your own records.",
      "Saved views keep the filters you use; make one your default. Counts open the records behind them, and Export downloads CSV or Excel.",
      // v1.102.0 (D-544, D-547): Approvals and Tasks in tabs, each with a full register.
      "Approvals has five tabs and Tasks four, each ending with a register of every matching request or task: searchable, sortable and paged, with no row limit.",
      // v1.103.0 (D-558, D-562): Information and Meetings in four tabs each.
      // v1.112.0 (D-649): Ticket Analytics → Time Analysis.
      "Tickets has a Time Analysis tab: how long IT takes from raising to completing (calendar and working hours), by department, employee, ticket type and priority, pending tickets by age and the busiest hours; every figure opens its tickets.",
      "Information and Meetings have four tabs each: acknowledgements and notice delivery, meeting performance, attendance and action items, each with its own register.",
      // v1.104.0 (D-569, D-572, D-574): Executive Intelligence, where the tour starts.
      "Executive Intelligence shows every module side by side, compares departments, lists what needs management attention today (each row opens the record) and twelve-month trends; managers can save their own widget layout.",
      // v1.105.0 (D-578, D-582): People & Departments and SLA & Compliance.
      "People & Departments shows each person's and department's work module by module (never one productivity score), grouped by department, head or manager; SLA & Compliance measures approval steps (working hours), tasks, tickets and MOMs against their due times, with a Breach Register.",
      // v1.106.0 (D-600, D-604): Trends & Forecasts and Data Quality.
      "Trends & Forecasts shows 12, 24 or 36 months where the data exists, compares periods and gives a straight-line estimate for the month in progress; the IT team works the Data Quality issues (assign, fix at the source, verify).",
      // v1.107.0 (D-610, D-615): Admin Intelligence & AI Analytics (IT team).
      "For the IT team, Admin → Insights works the same way: Summary, the four dashboards, Workload and AI Analytics share these filters and periods, and AI figures stay on their own tab, apart from business figures.",
      // v1.108.0 (D-620): the Report Centre; v1.109.0 (D-633): opened from the Export menu.
      "The IT team's Report Centre (last in the group) generates any report with the columns you choose, then saves it, schedules it (up to every financial year) and keeps a history of every run; an Analytics list's Export menu opens it with the page's filters for up to 50,000 rows.",
    ],
    path: "/users/analytics/executive",
    target: HEADER,
  },
  {
    id: "finish",
    section: "Everyday",
    title: "You're ready",
    intro: "That's the tour.",
    points: ["Help (in your account menu) explains every feature and status, and has Copy details for IT if something isn't working.", "Take the tour again any time from Help or your account menu."],
  },
];

// Steps left out when their page is hidden from the person.
export function tourStepsFor(canOpen: (path: string) => boolean): TourStep[] {
  return TOUR_STEPS.filter((step) => !step.path || canOpen(step.path));
}
