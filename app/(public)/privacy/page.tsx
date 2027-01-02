import type { Metadata } from "next";
import { APP_BRANDING } from "@/lib/branding";
import Link from "next/link";
import { PublicPage, Prose, COMPANY, CONTACT_EMAIL } from "@/features/public/PublicPage";
import { MailLink } from "@/features/ui/MailLink";

export const metadata: Metadata = {
  title: "Privacy policy",
  description: "How ARS CMS collects, uses, stores and protects information, including data received from Google APIs.",
  robots: { index: true, follow: true },
  alternates: { canonical: "/privacy" },
  openGraph: { type: "website", siteName: "ARS CMS", url: "/privacy", title: "Privacy policy · ARS CMS", description: "How ARS CMS collects, uses, stores and protects information.", images: [{ url: APP_BRANDING.ogImage, width: 1200, height: 630, alt: APP_BRANDING.logoAlt }] },
};

// v1.12.2 (D-161): the privacy policy Google's OAuth verification checks.
// It must describe, accurately, what the app does with Google user data and
// carry the Limited Use statement. Keep it true to the code: if the
// calendar sync changes what it reads or stores, update this page.
// D-249 (owner, v1.40.0): also covers the AI Assistant, Salesforce, profile
// photos, tasks and projects, notification choices, the weekly HOD email and
// encrypted off-site backups. D-250 to D-252 (v1.41.0): the installed app,
// phone and desktop notifications (push) and the daily session. v1.43.0: the
// v1.72.1 (D-395): the tab.s session storage of the last page (Back links).
// v1.80.0 (D-407): the same storage keeps a list's place (30 minutes) and the "Next waiting" flow.
// v1.88.0 (D-418): formulas are worked out from data already held (task dates, field values); Today is never stored; no new data, no page text changed.
// v1.87.0 (D-417): and, in the same tab only, the list a page was opened from (60 minutes) and folded groups (2 hours): page addresses and open/closed flags, never sent anywhere; no page text changed.
// layout cookie of the phone layout (v1.45.0: and the Compact mode cookie). v1.44.0 (D-273): people given a task by a
// request's background work step may read that request.
// v1.46.0 (D-277, D-278): the encrypted backup copy may go to an ARS Google
// Drive folder; security records are deleted after 90 days.
// v1.81.0 (D-408): full encrypted backups with every file and the server keys, restore and moves (Super Admin).
// v1.82.0 (D-409): moves app to app with pairing codes, S3, links and database to database.
// v1.89.0 (D-421): the sidebar's two small cookies (ars_sidebar, the person's fold choice; ars_vw, the window's width class) are named.
// v1.97.0 (D-491..D-500): who delegated a task, how and when (shown on the task and in its activity and the audit log).
const PRIVACY_EFFECTIVE = "2 January 2027"; // v1.132.0: a ticket shows the requester's mobile number (the WhatsApp number already on their account) to the people who can already open that ticket (its coordinators, the assigned employee, collaborators and IT); nothing new collected. The approval resumption behaviour (an approval type setting and a copy on each request) and the review cycle on a request are read from the request's existing history; nothing new collected or shared. v1.131.0: Template Hub: template files uploaded by IT, the Super Admin and Department PCs are stored on the ARS server (never sent to another service; Word previews are made on the server), with who uploaded, changed, deleted and restored each one and when; every download is recorded (who, which template, when); deleted templates are kept 30 days in the Recycle Bin, files taken out of use by a Replace 90 days (both as IT sets), then removed; the Department PC list (who may manage which department's templates). v1.129.0: voice dictation: the person's browser recognises speech (on the device where it can, otherwise the browser maker's speech service, Google or Microsoft, after a one-time notice; IT can require on-device only); ARS-CMS receives, sends and stores no audio and no spoken words, only the text a person keeps in a field and saves; per person only the dictation language and that the notice was read. v1.128.0: IT Assets: asset records linked to the people who hold them, handover acknowledgements (time and IP address), QR scan logs, asset documents, licence seats, audit findings and exit clearances; the camera is used only on the scan pages and pictures never leave the phone. v1.130.0: Dealer 360 is retired (it no longer reads or shows Salesforce accounts, and no dealer location is sent to OpenStreetMap); project rules can read Salesforce records instead, read-only, as the integration user: only the fields a rule names, secrets and KYC never; each task made keeps the record's object and Id (no other record data except what the rule puts into the task's title, description and fields), and the task's Salesforce panel reads a few fields live (kept minutes in memory); runs are logged without record data; nothing is written to Salesforce. v1.127.0: when an approver asks for changes, the respond-by date and time they choose is kept with their decision and the request, and the requester gets a "Make changes" task (in Tasks, with the approver's comment, who asked, the step and a link to the request), seen by the same people as any task; it is kept like any task, closed or cancelled with its request; nothing new collected from people or shared outside. v1.126.0: Dealer 360 now also shows, live and read-only, a dealer's individual Site Leads (number, site name, statuses, quantities, dates), Secondary Orders (number, status, quantities, dates, dealer-rejected reason), the Visits to its sites, and the names (not employee codes) of the executives and MDE/BDs on them, for the account, all of it or one sub-account; site contact people's names and mobiles, passwords and KYC are never read; nothing is stored in the ARS database (a few minutes in the server's memory only); amounts are no longer read for the performance tabs. v1.125.0: a comment hidden by the Super Admin is kept (text, who hid it, when, the reason) and shown only to the Super Admin; a file removed by the Super Admin is kept in storage with the reason; a change of requester moves who owns the request; nothing new collected or shared. v1.124.0: when the Super Admin adds a step to one request, that request keeps its own copy of its route (step names and the people asked, already part of the request); it is deleted with the request; nothing new collected or shared. v1.123.0: Dealer 360's performance review tabs read, live and not stored, the dealer's Dealer Targets, Dispatch Orders, Invoices, Secondary Orders and Site Leads, only as counts and totals (quantity, value) added up by month in Salesforce; never a single order, invoice or lead, a site contact or KYC; printing / saving as PDF happens in the person's own browser. v1.122.0: Dealer 360's Overview draws the dealer's saved location on an OpenStreetMap map (the dealer's coordinates are sent to OpenStreetMap to draw it; Open in Google Maps sends them to Google only when clicked), and reads, live and not stored, the dealer's invoice quantities summed by month and the account's recent field changes (never KYC). v1.121.0: reviewed, no change (Refresh reads the same Salesforce data again). v1.120.0: Dealer 360 shows Salesforce dealer accounts (customer data) live and read-only to people with Salesforce access, as their access allows; nothing is copied into the ARS database (a few minutes in the server's memory only); Customer KYC (Aadhaar, PAN, bank details) is never requested or shown; opening an account is audited (its Salesforce id only). v1.119.0: the All modules chat (Pico Bot may now read, for the person asking, every module they can open: projects, tickets, meetings, calendar, overdue items, collaborating and Analytics figures as well; only what they may see, never another team's; the modules read are kept with the answer as before). v1.117.0: reviewed, no change (the reason card collects the same reasons, with the same limits, kept where they were). v1.116.0: reviewed, no change (the editor's new layouts change only how the box looks and where its buttons are; Attach opens the screen's existing attachments, Emoji is built in; nothing new collected, shared or kept); v1.115.0: reviewed, no change (Waiting at my end shows a person only their own approval items, already on Waiting for me and Sent back for changes; nothing new collected, shared or kept); v1.114.0: formatted long text (the formatting is kept with the text) and pictures put into a text, stored like attachments and shown only to signed-in people; v1.113.0: the overdue report also lists a person's requests sent back for changes and not answered (the approver who asked, when, the step; copied to their manager as before), and a manager's team summary covers, per person, either their direct reports (the default, less shared) or everyone below them, as IT sets on their user record (one new setting per user, no new personal data); the pending approvals matrix only counts what Approval Analytics already shows the viewer; v1.112.0: reviewed, no change (Ticket Analytics → Time Analysis works out times from ticket moments already kept; nothing new collected, shared or kept); v1.111.0: reviewed, no change (an out-of-office of someone who isn't an approver is kept without a delegate: nothing new collected, shared or kept); v1.110.2: reviewed, no change (the same PDF link, now ending with its file name); v1.110.0: the daily overdue report on WhatsApp (the PDF at a 48-hour link for CEOITBox / Meta; a manager's team summary of everyone below them); v1.109.0: reviewed, no change (final QA; no new data, no new use); v1.108.0: the Report Centre (saved column choices; History from records already kept); v1.107.0: AI usage per person and per department downloadable by IT (Admin Intelligence); v1.103.0: per-person acknowledgement and action-owner figures in Analytics; v1.104.0 (same day): Executive Trends layout, Management Attention owners; v1.105.0 (same day): People & Departments, SLA & Compliance breach register; v1.106.0 (same day): the Data Quality issue register

export default function PrivacyPage() {
  return (
    <PublicPage>
      <Prose>
        <h1>Privacy policy</h1>
        <p className="text-label text-ink-muted">Effective {PRIVACY_EFFECTIVE} · approved by the head of IT, 2 November 2026</p>
        <p>
          This policy explains how ARS CMS (the &ldquo;app&rdquo;, at approval.arssteels.net), operated by {COMPANY} (&ldquo;ARS&rdquo;, &ldquo;we&rdquo;), handles information. The app is an
          internal workplace tool for ARS employees. Accounts are created by ARS&apos;s IT team; there is no public sign-up.
        </p>

        <h2>Information we collect</h2>
        <ul>
          <li>
            <strong>Account details</strong> entered by IT: name, user ID, work email address, WhatsApp number (for sign-in codes and notices), department, designation and reporting manager.
          </li>
          <li>
            <strong>Sign-in and security records</strong>: sign-in times, the method used, IP address and browser details, to protect accounts and to show people their own sign-in history. When a Google sign-in is refused, the reason and a shortened form of the Google email (for example ra***@gmail.com) are kept so IT can help.
          </li>
          <li>
            <strong>Work records</strong> people create in the app: approval requests and decisions, comments and mentions (with every earlier version of an edited or deleted comment, who changed it and when), tasks and projects (with who delegated a task, to whom, how (one subtask each or handed over) and when, shown on the task as &ldquo;Delegated by&rdquo; and kept in its activity and the audit log like any assignment; with their saved tabs and views, and each person&apos;s row-height choice for task lists; emoji reactions on task comments and who gave them; each person&apos;s starred projects and the order and sort of their sidebar project lists, their task pane width, whether tasks open in the side pane or a dialog, and their celebrations choice; each person&apos;s own My Tasks tabs and saved views (with each tab&apos;s range), their own Task Summary sections, where they put each of their tasks, their section rules and the day the rules last ran, and a note in a task&apos;s activity when a rule moves it (shown only to that person); a Task Summary CSV download is made when asked and not kept (only who downloaded it, when and how many rows is recorded); who each person shares their Task Summary with (read-only), who shared it and when, and when a share was removed and by whom (kept as the record of sharing while the accounts exist); each person&apos;s private Task Summary notes (only they can read them, not their managers, the people they share with or IT through the app; kept until they clear them or the account is removed); requests to open someone&apos;s Task Summary, with the optional note, who answered and how (kept as the record while the accounts exist); the managers above a person in the reporting line can also open their Task Summary, read-only; anyone who opens someone else&apos;s Task Summary sees only the tasks they may already see, and the tasks they may not see are left out altogether; each person&apos;s chosen Task Summary columns (Customise › Fields) and each Board and Calendar tab&apos;s settings (what it shows, its sort, weekends, weeks or months); each person&apos;s Home layout (which widgets, their order and width) and their private notepad, which the app shows only to them and keeps while their account exists; projects&apos; custom fields and their values on tasks (including people chosen in a People field, links between tasks, and each person&apos;s timer start and stop times on a task), and a field library shared across the organisation; links between tasks with their type, each project&apos;s scheduling choices, and for 7 days a record of dates moved together so the person who moved them can undo it; status updates with their owner, dates, Summary and Next steps, the completed tasks picked as highlights, who was told, and whether the project&apos;s owner gets a Friday reminder; project forms (their questions, settings, cover image and every published version) and each form submission: the answers, the files attached, who submitted it (name and email from their account) and when, kept as a record with the task it became, which is created by the app&apos;s own system account &ldquo;ARS-CMS Automation&rdquo; (it never signs in) and shows the answers to the people who can see the task; project dashboards (each widget&apos;s title, chart setup or text, size and order, and who last changed it) and each project&apos;s Workload capacity for its people (how much work a person can take on per working day in that project, set by the project&apos;s owners and editors); dashboard charts and Workload are worked out when they are shown, only from tasks the viewer may see, and are not stored; project automations (each rule&apos;s name, trigger, steps, conditions, owner and who changed it), a run log of each rule&apos;s last 200 runs (when, what started it, the task, each step&apos;s result and any error), and for rules started from another system by a web request (a webhook) a log of each call: when, whether it was accepted, and the JSON the other system sent (which may name people or contain what they typed), kept for 30 days; changes an automation makes to tasks are recorded as made by &ldquo;ARS-CMS Automation&rdquo; for the rule, on behalf of its owner; portfolios (name, colour, owner, who can see it, description, dates, the projects and portfolios in it with who added each and when, their priority and the values of the portfolio&apos;s own columns, its members and their roles, its status updates with their author, and each person&apos;s starred portfolios); a portfolio never shows anyone a project they can&apos;t already see, and its figures and charts are worked out when shown, only from projects the viewer may see, and are not stored; project templates (a copy of a project&apos;s structure: sections, tasks with their dates as days from the start, custom fields and their values, the people its tasks were given to as placeholders, dependencies, tabs, dashboard, form and automation drafts), who saved each and whether IT made it an organisation template everyone can use; tasks imported from a CSV or Excel file (the file itself is read and not kept; the tasks made from it are kept like any other task, and who imported which file and how many rows is recorded); exported files are made when asked and not kept; personal calendar addresses (calendar feeds) for My Tasks or a project: only a one-way fingerprint (hash) of the secret address is stored with who it belongs to, when it was made, last read and stopped; a calendar app that has the address reads the names, numbers, due dates, assignee and priority of the open tasks the person may see at that moment; project messages (subject, formatted text, @mentions, attached files, who wrote each and when, replies, emoji reactions and who gave them, and every earlier version of an edited or deleted message with who changed it and when), shown to everyone who can see the project; each project&apos;s page (its title and text, links to tasks, who last saved it, and its newest 50 versions with who saved each and when); time logged on tasks (whose time, the day, how long, an optional note, whether it was timed with Start/Stop and when the timer was started, who changed an entry and when) and each task&apos;s time estimate, shown to the people who can see the task and added up for the project and its charts; the Files tab only lists files already kept with tasks and messages; with their descriptions, files, followers and
            history), information notices and acknowledgements, meetings (who owns, coordinates and attends them, their points, attendance, minutes, decisions, action items and follow-up notes), tickets (what was asked, its form answers and files, who raised, coordinated and did the work, remarks, the confirmation with an optional rating and feedback; the requester&apos;s name, employee ID, department, email and mobile number (the WhatsApp number on their account; since v1.132.0) are shown to the ticket&apos;s coordinators and the assigned employee; remarks marked internal, and their files, are seen only by the coordinators and the assigned employee; the people added to follow a ticket as collaborators, who added each and when, and who removed them and when (a removal is recorded, not erased, and kept with the ticket like a request&apos;s collaborators); a collaborator sees that ticket, its public remarks and files, and the requester&apos;s details shown on it, never internal remarks or any other ticket),
            calendar entries people add, and attached files and pasted images.
          </li>
          <li>
            <strong>Formatted text</strong> (since v1.114.0): descriptions, comments, remarks, notes and other long text can be formatted (fonts, colours, lists, tables, links and
            pictures). The formatting is kept with the text, in the same record, and shown to the same people who can read that text. A picture put into a text is stored like an
            attached file (who added it, when, its type and size), at a private address that only signed-in people can open; it stays while the text that uses it exists (see Keeping and
            deleting information). Links in a text are kept as typed and open in a new tab. Messages on WhatsApp and phone or desktop notifications carry only the words, never the
            formatting or pictures; emails carry the formatting, and a picture in an email is a link that opens in ARS-CMS after signing in.
          </li>
          <li>
            <strong>Profile</strong> details people add themselves: a profile photo and a short &ldquo;About me&rdquo;, shown to colleagues on their profile card.
          </li>
          <li>
            <strong>Preferences</strong>: which notifications reach a person in the app, by email and on WhatsApp, quiet hours (Do not disturb), the screen theme and view, saved searches and views, and the approval templates a person saves (a name and the approval levels and approvers they chose; never the request&apos;s details or files), seen only by that person.
          </li>
          <li>
            <strong>AI Assistant (Pico Bot) conversations</strong>, only for people IT has given access: the questions they ask and the answers, kept for the period IT sets.
          </li>
          <li>
            <strong>Devices that get notifications</strong>, only when a person turns notifications on for a device: the push address and keys the browser gives for it (stored encrypted), the kind of
            device, the browser and operating system, and when it was added and last reached. It is used only to send that person&apos;s ARS notifications.
          </li>
          <li>
            <strong>Google sign-in</strong>: if a person signs in with Google, we receive their Google account email and account identifier to match them to the account IT created. The identifier is kept with the account so the same Google account is recognised later, and when Google reports a new primary email for it (for example after a company email domain change) the account&apos;s email is updated to it; the change is recorded in the audit log.
          </li>
          <li>
            <strong>Google Calendar data</strong>, only if a person chooses to connect their Google Calendar (see below).
          </li>
        </ul>

        <h2>Google Calendar: what we access and why</h2>
        <p>Connecting Google Calendar is optional and done by each person for themselves. With their permission, the app requests these Google scopes:</p>
        <ul>
          <li>
            <code>https://www.googleapis.com/auth/calendar.events.owned</code>: limited to calendars the person owns. Used to add, update and remove events in the one calendar they choose, for their own approval due times, task due dates,
            information dates and personal entries, and to read the events in that calendar so their own Google events appear in their ARS calendar and changes made on either side are kept in step.
          </li>
          <li>
            <code>https://www.googleapis.com/auth/calendar.calendarlist.readonly</code>: to list the person&apos;s calendars so they can pick which one to use.
          </li>
          <li>
            <code>openid</code> and <code>email</code>: to show which Google account is connected.
          </li>
        </ul>
        <p>
          <strong>What we store:</strong> for each connected person, their Google account email, the calendar they chose, the access and refresh tokens Google issues (encrypted with AES-256-GCM on
          our server and never sent to the browser), a sync marker, and copies of the events in their chosen calendar (title, notes, start and end times) from 30 days back onwards. Event copies are
          shown only to that person in their own ARS calendar. Events the app writes to Google show a reference number and a link, not the content of the underlying record.
        </p>
        <p>
          <strong>How we use it:</strong> only to provide the calendar feature to the person who connected it. Google Calendar data is not used for any other purpose, is not shown to other people
          (including administrators), and is not used for analytics about individuals.
        </p>

        <h2>Limited Use disclosure</h2>
        <p>
          ARS CMS&apos; use and transfer to any other app of information received from Google APIs will adhere to the{" "}
          <a href="https://developers.google.com/terms/api-services-user-data-policy" className="link" rel="noopener noreferrer">
            Google API Services User Data Policy
          </a>
          , including the Limited Use requirements. In particular, we do not sell Google user data, do not use or transfer it for advertising, do not use it to determine credit-worthiness or for
          lending, do not use it to develop, improve or train generalised or non-personalised AI or machine-learning models, and do not allow humans to read it except with the person&apos;s
          consent, where needed for security (for example investigating abuse), to comply with the law, or where the data has been aggregated and anonymised for internal operations.
        </p>

        <h2>AI Assistant (Pico Bot)</h2>
        <p>
          The AI Assistant is switched on by IT for chosen people only. When someone asks a question, the question, the recent turns of that conversation and the business data needed to answer
          it are sent to the AI provider IT has chosen (Anthropic Claude, OpenAI ChatGPT, xAI Grok, DeepSeek, Groq, Google Gemini or NVIDIA), under that provider&apos;s API terms. Only
          data the person is allowed to see is used; a provider is only given business data if IT has allowed it. The assistant reads data; it can&apos;t approve, send or change anything.
          When the Salesforce connection is set up, selected Salesforce records are copied read-only into ARS for the assistant to use. Answers can be wrong, so important figures should
          be checked. Since 22 December 2026 the default <strong>All modules</strong> chat may answer one question from every module the person can open: approvals, tasks,
          projects and portfolios, tickets, meetings (with their minutes and action items), information and inbox notices, ARS calendar entries, company holidays and who is out of office,
          overdue items, items shared with them, and Analytics figures (and Salesforce only if they already have it). Only the records needed for the question are sent, in short lists
          (record number, title, status, dates, people&apos;s names and a link), and only what that person may already open: their own records, or for &ldquo;my team&rdquo; the people
          below them in the reporting line. A module they can&apos;t open is never read. IT can switch this chat off. <strong>Google Calendar data is never sent to an AI provider.</strong> In a Draft task, the optional &ldquo;write with Pico Bot&rdquo; button sends only the task&apos;s
          name and the text the person typed.
        </p>

        <h2 id="voice-dictation">Voice dictation</h2>
        <p>
          Since 27 December 2026 (v1.129.0) text fields have a <strong>microphone</strong>: you speak and your <strong>browser</strong> turns it into text at the cursor. ARS-CMS
          itself never receives, sends or stores <strong>audio</strong>, never keeps a recording or a history of what was said, and never logs spoken words: the only thing saved is the
          text you leave in the field when you save the form, exactly as if you had typed it.
        </p>
        <p>
          Where your browser can recognise speech <strong>on your device</strong>, it does (nothing leaves the device). Otherwise the browser uses its maker&apos;s own speech service
          (Google for Chrome, Microsoft for Edge, Apple for Safari), and the first time you dictate this notice is shown before anything is sent: &ldquo;Your speech is processed by your
          browser&apos;s speech service (Google/Microsoft); ARS-CMS doesn&apos;t store audio.&rdquo; That service handles the sound under the browser maker&apos;s own privacy terms. IT can
          set dictation to <strong>On-device only</strong>, so speech is never sent to a speech service (where the device can&apos;t recognise it, the microphone says &ldquo;Not available on
          this device&rdquo;), or switch dictation off. For each person ARS-CMS keeps only the dictation <strong>language</strong> they chose and <strong>that they read the notice</strong>
          (with the date). The microphone is used only while you dictate; it is released when you stop, leave the page or the tab, or the field closes.
        </p>

        <h2>Salesforce records in project rules</h2>
        <p>
          Since 27 December 2026 (v1.130.0) a project&apos;s owners can build a rule that starts when <strong>a Salesforce record matches conditions</strong>. ARS then reads
          that Salesforce object on a schedule (every 5 to 60 minutes), <strong>read-only</strong>, as the Salesforce integration user the Super Admin connected, and makes
          <strong> one task per matching record</strong> in the project. Only the fields the rule names are read (for its conditions, the task&apos;s title, description, due
          date, priority, assignee, custom fields and the task&apos;s Salesforce panel). <strong>Passwords, session ids, Customer KYC</strong> (Aadhaar, PAN, bank details) and
          other secret or encrypted fields are never offered, read or shown. For each task made, ARS keeps the record&apos;s object name and Salesforce Id, when it was last
          seen changed, and whether its person was matched to an ARS user (by the email of a Salesforce user, or an employee&apos;s code or email); the values the rule copies into
          the task are kept like any task&apos;s text. The task&apos;s <strong>Salesforce panel</strong> reads a few of the record&apos;s fields live when the task is opened (kept a few
          minutes in the server&apos;s memory, not stored) and links to the record in Salesforce. These tasks are seen by the same people as any task in that project. Each check is
          logged in the rule&apos;s run history with the record&apos;s Id only, never its data. <strong>Nothing is ever written to Salesforce.</strong> The Super Admin can switch
          Salesforce rules off at any time (Connections → Salesforce).
        </p>
        <p>
          <strong>Dealer 360 was retired</strong> on 27 December 2026 (v1.130.0): it no longer reads or shows Salesforce dealer accounts, and no dealer&apos;s location is sent to
          OpenStreetMap any more. What it recorded before (the audit of who opened which account, by Salesforce id) is kept with the rest of the audit log.
        </p>

        {/* v1.128.0 (D-772..D-790): IT Assets. */}
        <h2>IT Assets</h2>
        <p>
          Since 27 December 2026 (v1.128.0), when IT switches it on, <strong>IT Assets</strong> keeps ARS&apos;s IT equipment (laptops, phones, monitors, printers, network devices,
          software licences and the like) and links each asset to the employee who holds it, their department and its location. For this it keeps: <strong>who holds which asset</strong>,
          from when to when (every earlier holder is kept as the asset&apos;s history); the <strong>handover</strong> documents, and when the employee <strong>acknowledged</strong> receiving
          them, with the <strong>IP address</strong> the acknowledgement came from and any note they wrote (the acknowledgement is their digital receipt); <strong>problems reported</strong>,
          repairs and their tickets; which <strong>licence or subscription seats</strong> are given to a person (never a licence key); <strong>physical audit</strong> findings (where an asset
          was found, with whom and in what condition, and who checked it); <strong>exit clearances</strong> (a leaving employee&apos;s last working day and what they returned); and files
          IT uploads to an asset (<strong>invoices, photos of the equipment, warranty cards</strong>), stored like other attachments.
        </p>
        <p>
          <strong>QR scans:</strong> every scan of an asset&apos;s QR label, or Asset ID typed on the scan page, is logged with who scanned, what was scanned, the result and when (for a scan
          made without signal during an audit, also the time the phone recorded it; such scans wait in the phone&apos;s browser storage until they are sent, then are removed from it). The
          <strong> camera</strong> is used only on the scan pages, only after the person allows it, and only while the page is open. The picture is read on the phone itself to find the QR
          code: <strong>no picture or video is sent to ARS or stored</strong>, only the text of the code. The app tells browsers that only its own pages may use the camera.
        </p>
        <p>
          <strong>Who sees it:</strong> an employee sees the assets they hold; a manager those held by everyone below them in the reporting line; the IT team, Finance, HR, Management and
          auditors whom the Super Admin has given an IT Assets role see the register as their role allows. Costs and book values are shown only to the IT Assets admins, Finance and
          Management, and network details (hostname, MAC and IP address of a device) only to the IT team. Messages about assets go in the app and by email (not WhatsApp). Every change
          is in the asset&apos;s history and the audit log.
        </p>

        {/* v1.131.0 (D-840..D-851): Template Hub. */}
        <h2>Template Hub</h2>
        <p>
          Since 2 January 2027 (v1.131.0), when IT switches it on, <strong>Template Hub</strong> keeps each department&apos;s standard document templates (Word and PDF files). The files
          are uploaded by the IT team, the Super Admin and the department&apos;s <strong>Department PCs</strong> (persons in charge) and are <strong>stored on the ARS server</strong>, outside
          the public web folder, under names the server makes; they are opened only through the signed-in app. A Word preview is made <strong>on the ARS server</strong>: no template is sent
          to any outside service to show it. A PDF preview opens in the person&apos;s own browser.
        </p>
        <p>
          For each template ARS keeps its name, description, category, file name, type and size, <strong>who uploaded it and when</strong>, who last changed it, and for a deleted one who
          deleted it and when. An activity list records every upload, change of details, file replacement, deletion, restore and permanent deletion, and <strong>every download</strong>
          (who downloaded which template and when); the management actions are also in the audit log. Opening a preview is not recorded. The activity is shown to the IT team and the
          Super Admin, and to a Department PC for their own departments; employees see only their department&apos;s templates, never who downloaded them.
        </p>
        <p>
          <strong>How long:</strong> a deleted template stays in the Recycle Bin for 30 days (IT can change this), then the file and its record are removed for good; the Super Admin can
          remove one sooner. When a file is replaced, the earlier file is kept out of sight (nobody can open or download it) for 90 days (IT can change this), then removed. The activity
          list and the audit log are kept like the rest of the audit records. Templates are part of the encrypted backups.
        </p>

        <h2>The installed app and phone and desktop notifications</h2>
        <p>
          ARS CMS can be installed on a phone or computer. The installed app keeps only its own program files and images on the device, never pages, records or files: everything comes from the
          server each time. When a person turns on notifications, ARS sends each notification through the push service of that device&apos;s browser maker (Google for Chrome and Android, Apple for
          Safari, Mozilla for Firefox, Microsoft for Edge). The message is encrypted so that only the device can read it. By default a notification shows its title and a plain line, without amounts
          or other details, because it can appear on a lock screen. A person can turn notifications off for a device, remove a device, or choose which kinds of message come, at any time
          (Profile &rarr; App &amp; devices and Profile &rarr; Notifications). Signing out does not stop notifications on a device; removing the device does.
        </p>
        <p>
          On a phone, a tablet or the installed app, a sign-in lasts until midnight (India time), so people aren&apos;t asked to sign in again during the day; on a computer it ends after a period
          without activity. Keep your devices locked.
        </p>
        <p>
          On a screen narrower than 768 pixels ARS CMS shows its phone layout. To pick the right layout, the browser keeps one small cookie, <code>ars_layout</code>, holding only the word
          &ldquo;mobile&rdquo; or &ldquo;desktop&rdquo; for a year. It holds nothing about the person, and the app works the same without it. If you turn on
          Compact mode in a phone list, a second small cookie, <code>ars_m_compact</code>, keeps that choice (&ldquo;1&rdquo; or &ldquo;0&rdquo;) on that device for a year. On a
          computer or tablet, folding or opening the sidebar is kept in <code>ars_sidebar</code> (&ldquo;rail&rdquo; or &ldquo;open&rdquo;); until you choose, a tablet-sized window starts with
          the sidebar folded, and <code>ars_vw</code> keeps only the word &ldquo;tablet&rdquo; or &ldquo;wide&rdquo; so the next page opens the same way. Both stay on that device for a year
          and hold nothing about the person.
        </p>
        <p>
          When you resize a column, the browser keeps the widths you chose (numbers only, per page and table) in its own storage on that device, so the table opens the same way next time. The
          Timeline and Gantt scale and the Gantt&apos;s &ldquo;Show critical path&rdquo; and &ldquo;Show slack&rdquo; choices are kept the same way. They never leave the device, hold nothing
          about you or your records, and go when you clear the browser&apos;s site data.
        </p>
        <p>
          So that a Back link can return you to the page you came from, each browser tab also remembers the address of the last page of ARS CMS you opened in it (the tab&apos;s own session
          storage). It never leaves the device and goes when you close the tab. The same storage keeps, for 30 minutes, how far down a list you were and which of its links you
          opened, so Back returns you to the same place on the list, and which request you opened from Waiting for me, so that after your decision the next request waiting for you
          opens. A draft task you are typing is kept there too until you create it or close it.
        </p>

        <h2>How information is shared</h2>
        <p>We do not sell personal information. Information is shared only:</p>
        <ul>
          <li>inside ARS, with the colleagues a record involves (for example the approvers of a request, the people an FYI step tells, and the people given a task from it, who may read that request; and the collaborators added to follow a request by its requester, its approvers or IT, or to a task by its assignee, creator or the others allowed, who then see it), as the app&apos;s access rules allow;</li>
          <li>
            with service providers that run parts of the app for us, under their terms: GoDaddy (hosting), Cloudflare (network and security), Google Firebase (Google sign-in), GoDaddy and Resend (email: sent from our GoDaddy-hosted mailbox, or through Resend),
            CEOITBox (WhatsApp messages), the browsers&apos; push services (to deliver phone and desktop notifications, encrypted), the AI providers above (for the AI Assistant only), Salesforce
            (only when ARS connects it) and, when IT switches it on, an S3-compatible storage
            provider, or a Google Drive folder belonging to ARS, that keeps an <strong>encrypted</strong> copy of the daily backup outside the hosting account (only ARS holds the key). Google Calendar data is not shared with any of them beyond the hosting,
            network and encrypted backups that carry it;
          </li>
          <li>
            with a person&apos;s reporting manager (or, when they have no active manager, the head of their department), when IT switches on the <strong>daily overdue report</strong>: once
            each working day, each person who has overdue work gets one email, with a PDF of the same list, of only their own overdue approvals, requests of theirs sent back for changes and not answered in time (with the approver who sent it back and when; since v1.113.0), tasks, project tasks, tickets and meeting items
            (numbers, titles, who raised them, departments, due dates, how many days late, status, priority and links), and that email and PDF are copied to the manager. The manager (or head) can
            also open that person&apos;s current report in the app. Nobody else&apos;s items are ever in a person&apos;s report. The emails go through the same email providers as every other
            message. Since v1.110.0 IT may send the same report on <strong>WhatsApp</strong> instead of (or as well as) email: the person gets a WhatsApp message through CEOITBox (the
            app&apos;s WhatsApp provider) with their first name, the date, how many items are overdue and how late the oldest is, and the same PDF, which CEOITBox and WhatsApp (Meta) fetch from
            an unguessable link that works for 48 hours; and each manager gets one <strong>team summary</strong> on WhatsApp, with a team PDF of the people in their team who have overdue work. Since v1.113.0 IT sets per
            manager (Admin &rarr; Users, &ldquo;Team reports cover&rdquo;) whether that team is their <strong>direct reports</strong> only (the default) or <strong>everyone below
            them at every level</strong>; the same setting decides which people appear in scheduled reports and alerts about &ldquo;My team&rdquo; emailed to them: each person&apos;s name and the same item details. The manager can see the same team view in the app under
            Overdue items &rarr; My team, and there a Whole team view of everyone below them at every level (with who each person reports to), as Analytics &ldquo;My team&rdquo; already allows;
          </li>
          <li>
            in <strong>Analytics</strong>, with the people above someone in the reporting line: since v1.101.0, &ldquo;My team&rdquo; in every Analytics module (approvals, tasks,
            information, people and departments, tickets and meetings) covers the person viewing and everyone below them in the reporting line at every level (their direct reports, their
            reports&apos; reports, and so on), so a manager sees the figures, lists and downloads of their whole reporting line. A person with nobody reporting to them sees only their own
            records under My team. Nothing new is collected or stored for this: the figures are worked out when the page opens, from the reporting manager IT already records;
          </li>
          <li>
            in <strong>Approval and Task Analytics</strong> (v1.102.0), within the same scopes: per-approver figures (decisions made, approved, rejected, sent back, waiting and
            overdue, and the average and median time to decide) and per-assignee task workload (assigned, completed, open, overdue, due today and blocked) are shown to the people
            whose scope covers those approvers and assignees (their managers up the reporting line, the HOD of their department, and the IT team). These are worked out from
            approval and task records the app already keeps; nothing new is collected or stored, and they are labelled as workload indicators, not performance scores;
          </li>
          <li>
            in <strong>Information and Meeting Analytics</strong> (v1.103.0), within the same scopes: per-person acknowledgement figures (records received, opened in ARS,
            acknowledged, still pending, and when they were opened and acknowledged), per-person meeting attendance and open meeting action items (open, overdue, waiting for
            confirmation), and whether a notice was sent, delivered, skipped or failed on each channel. A recipient&apos;s name is shown to the sender of the information, to
            IT, and to people whose scope covers that recipient (their managers up the reporting line and the HOD of their department); otherwise the row is counted but the
            name is hidden. Email has no delivery receipt, so an email is shown as sent (or as failed when sending failed), never as delivered. All of this is worked out from records the app already
            keeps; nothing new is collected. A large Ticket register download made in the background by IT is kept as a private file for 7 days, like every background export;
          </li>
          <li>
            in <strong>Executive Intelligence</strong> (v1.104.0), within the same scopes: <em>Management Attention</em> lists each overdue approval step, task, project
            task, ticket, MOM action, meeting not conducted and missed follow-up point with the name and department of the person who must act, the same records the daily
            overdue report already sends them. A manager sees the records of the people below them in the reporting line, a head of department those of their department&apos;s
            people, and IT everyone&apos;s; Management-only meetings stay hidden from people not on them. Nothing new is collected: it is worked out when the page opens. A
            manager&apos;s chosen Executive Trends widgets (which, their order and width) are kept with their account, like their Home layout, and shown only to them;
          </li>
          <li>
            in <strong>People &amp; Departments</strong> (v1.105.0, replacing the Employee and Department boards), within the same scopes (a manager: the people below them in
            the reporting line; a head of department: their department&apos;s people; IT: everyone): each person&apos;s name, User ID, department, designation and
            reporting manager today, with their own counts per module (requests raised, approval steps decided and waiting, tasks, information sent and acknowledged,
            meeting actions and tickets assigned), and the same added up by department, head of department or reporting manager. A person made inactive still appears
            while they have records in the period, marked inactive, so the totals add up. These are workload and delivery counts, never a productivity score;
          </li>
          <li>
            in <strong>SLA &amp; Compliance</strong> (v1.105.0), within the same scopes and modules: each approval step, task, ticket and meeting MOM against its due time,
            with the name and department of the person responsible (approver, assignee, ticket assignee, meeting Coordinator), when it was due, when it was done and how
            late. Nothing new is collected: all of this is worked out from records the app already keeps, when the page opens;
          </li>
          <li>
            in <strong>Data Quality</strong> (v1.106.0), seen and used only by the IT team (the people who could already see the data-quality checks): each record the checks find
            (a request, task, information item, acknowledgement or person with missing or inconsistent data) is kept as an issue with the record&apos;s number and title, its department,
            when it was found, who it is assigned to, its comments, who marked it fixed or verified it and when. Its history (every assignment, comment and change) is append-only and
            kept as a company record, like the audit log; each action is also in the audit log. Trends &amp; Forecasts (v1.106.0) works out its figures from the records the app
            already keeps; nothing new is collected for it;
            in <strong>Admin &rarr; Insights</strong> (v1.107.0, Admin Intelligence &amp; AI Analytics), for the IT team and the Super Admin only: the approval figures
            per approval type, department, approver and raiser, what waits on each person, and how the AI Assistant is used per person and per department (questions,
            conversations, failed answers, tokens and the last time used; who among the people allowed AI asked at least once). These were already shown there; IT can
            now also download them as CSV or Excel, and each download is recorded in the audit log. The content of AI conversations is never shown or downloaded there.
            Nothing new is collected;
          </li>
          <li>
            in the <strong>Report Centre</strong> (v1.108.0), used only by the IT team and the Super Admin (the people who could already use Reports): each report shows only what
            the person running it may see, worked out when it runs (a scheduled report: with the permissions of its owner, and of each person added to it, at that moment). A saved
            report keeps its filters and the columns chosen, with the saved filters it always kept; a schedule may now run every financial quarter or once a financial year. The
            History tab shows each person their own downloads, background exports and scheduled deliveries, read from records the app already keeps (the audit log and the export
            and delivery records); nothing new is collected. Background exports are kept as private files for 7 days, as before;
          </li>
          <li>where the law requires it.</li>
        </ul>

        <h2>Security</h2>
        <p>
          The app is served only over HTTPS. Access is checked on the server for every page and action. Secrets and Google tokens are stored encrypted. Changes and sensitive actions are recorded in an
          audit log that cannot be edited. Daily backups carry a checksum, can be encrypted (AES-256-GCM), and are encrypted before any copy leaves the server.
        </p>
        <p>
          <strong>Full backups and moving the system (Super Admin only).</strong> The Super Admin can put the whole system in one backup file: every record, every attached file and the
          server&apos;s own keys and passwords (so the system can be rebuilt on another ARS server). The file is encrypted end to end (AES-256-GCM, with a key made from a passphrase the Super Admin
          types; the passphrase is never stored) and each part carries a checksum. It is kept in the server&apos;s private storage, downloaded by the Super Admin, or copied to the ARS Google Drive
          folder; scheduled copies use a separate server key. Before any restore a safety copy of the system as it is is made the same way. Every download, restore and display of the keys is
          recorded in the audit log and told to the Super Admin by email and WhatsApp. A restore puts back the records as they were at the backup&apos;s time and signs everyone out.
        </p>
        <p>
          <strong>Moving the system to another ARS server.</strong> The Super Admin can send that encrypted file straight to another ARS server, let one fetch it, keep a copy in
          ARS&apos;s S3-compatible storage, or copy the database straight into another ARS database. Each move to another server needs a one-time pairing code made on the other server
          (only a fingerprint of it is stored; it expires within hours and works once); the address of the other server and of the computer that used the code are recorded. The file
          stays encrypted on the way. Database passwords and links typed for a move are used only while it runs and never stored.
        </p>

        <h2>Keeping and deleting information</h2>
        <ul>
          <li>
            <strong>Google Calendar:</strong> disconnecting (Profile → Calendar → Disconnect Google Account) revokes the app&apos;s access at Google, deletes the stored tokens, and removes the copies of
            Google events from the person&apos;s ARS calendar. A person can also remove access at any time from their Google Account (Security → Third-party apps with account access). Events the app
            added to Google stay unless the person ticks &ldquo;Also remove the events ARS added&rdquo; when disconnecting.
          </li>
          <li>
            <strong>Work records</strong> are kept as ARS&apos;s business records, following ARS&apos;s retention rules. Accounts are switched off rather than deleted, to keep the history of decisions
            intact. Records under a legal hold are kept until the hold is released. <strong>Project automation</strong> run logs keep each rule&apos;s last 200 runs; the content of web requests (webhook calls) sent to a rule is deleted automatically after 30 days. <strong>Deleted tasks and projects</strong> stay in Deleted for 30 days (they can be restored); after that they are removed
            for good with their comments, reactions, files, fields and history (a project also with its intake forms, the answers submitted through them, its dashboards and capacity settings, and its place in every portfolio). Deleted portfolios are kept for 30 days, then removed for good with their members, columns and values, and status updates (the projects in them are never touched), unless IT has turned this off. A deleted custom field can be restored for 30 days; after that it is removed for good with its values. A ticket&apos;s or meeting&apos;s task and the tasks of a request under a legal hold are never removed this way.
          </li>
          <li>
            <strong>AI conversations</strong> are removed after the period IT sets (unless a legal hold applies). <strong>Backups</strong> are kept for a limited number of days, then deleted. Full backup files stay in the server&apos;s private storage until the Super Admin deletes them (scheduled ones: the newest few the Super Admin chooses; a backup made only to download: until downloaded, at most 24 hours).
          </li>
          <li>
            <strong>Security records</strong> (sign-in attempts, WhatsApp code records, ended sessions and used security or set-password links) are deleted automatically after 90 days, unless a
            legal hold applies. The audit log is kept. Requests and their history are never deleted automatically.
          </li>
          <li>
            <strong>Items the Super Admin deletes</strong> (approval requests, tasks and tickets) first go to a &ldquo;Deleted items&rdquo; bin: they are hidden from everyone at once, with their
            notifications, and the Super Admin can restore them. Only after 30 days in the bin, and only when the Super Admin confirms by typing the item&apos;s number, can it be deleted
            permanently: its details, history, comments, files and notifications are then removed for good (never automatically, and never while a legal hold applies). The audit log keeps a
            record that the item existed and who deleted it, and is never erased. <strong>Archived</strong> items are kept as they are, read-only.
          </li>
          <li>
            <strong>A request whose steps the Super Admin changed</strong> (v1.124.0, Add a step) keeps its own copy of its route: the step names and the people asked, which are already part
            of the request. It is kept as long as the request and deleted with it; the approval type itself is not changed. The same holds when the Super Admin removes, renames or
            reorders a step or changes how it decides (v1.125.0).
          </li>
          <li>
            <strong>Changes asked by an approver</strong> (v1.127.0): the <strong>respond-by</strong> date and time the approver chooses is kept with their decision and the request,
            shown to the people who can see the request and used for reminders and the overdue report. The requester also gets a <strong>Make changes</strong> task in Tasks with the
            approver&apos;s comment, who asked, at which step and a link to the request; it is seen by the same people as any task (the requester, the approver and their managers in the
            reporting line) and kept like any task. It closes when the request is resubmitted, or is cancelled with a note when the request no longer needs changes.
          </li>
          <li>
            <strong>A comment hidden by the Super Admin</strong> (v1.125.0) is never deleted: its text, who hid it, when and the reason are kept, shown only to the Super Admin and in the
            audit log; everyone else sees &ldquo;Hidden by Super Admin&rdquo;. <strong>A file removed by the Super Admin</strong> is hidden from the request but kept in storage with
            who removed it and why, as long as the request is kept. <strong>A change of requester</strong> makes the new person the request&apos;s owner from then on (they see it and get
            its messages); both people are told and the history keeps who it was before.
          </li>
          <li>
            <strong>Changes and items made by the Super Admin for someone else:</strong> when the Super Admin changes an item (with a reason) or raises a request, task or ticket on a
            person&apos;s behalf, the item&apos;s history and the audit log record that the Super Admin did it, the reason, and the values before and after; the people involved are told.
          </li>
          <li>
            <strong>Daily overdue report:</strong> for each report sent, the app keeps the day, the person, who was copied, how many items of each kind it held, the record numbers it listed and a
            fingerprint of its content, as the record that it was sent (kept with the other work records). The PDF is made for the email and is not stored in the app; the copy in each
            mailbox follows that mailbox&apos;s own retention. A PDF sent on WhatsApp (v1.110.0) is kept in the app only behind its link, for 48 hours, and is then deleted; the app keeps
            the day, the person, how many people and items it held and a fingerprint of it. The copy in WhatsApp follows WhatsApp&apos;s and the phone&apos;s own retention.
          </li>
          <li>
            <strong>IT Assets</strong> (v1.128.0): asset records and their history (holders, handovers and acknowledgements, transfers, returns, repairs, audit findings, scans, licence
            seats, exit clearances and the files on an asset) are kept as ARS&apos;s business records for as long as the asset is on the register and after it is disposed of; they are
            not deleted automatically. An unfinished draft can be discarded by IT. Reminders sent about assets are recorded so they are never sent twice.
          </li>
          <li>
            <strong>Profile photo and About me</strong> can be changed or removed by the person at any time from Profile.
          </li>
          <li>
            <strong>Devices that get notifications</strong> stop at once when removed or when notifications are turned off on them, or when the push service says the device is gone; their record
            is deleted 90 days later.
          </li>
        </ul>

        <h2>Your choices and rights</h2>
        <p>
          People can see their own details and sign-in history in the app, add or remove their photo, choose which notifications they receive (and pause them), see and remove the devices that get
          their notifications, and connect or disconnect Google Calendar. Heads of department may receive a weekly email summarising their department&apos;s requests, if IT switches it on. When IT switches on the daily overdue report, each person with overdue work gets it by email (with a PDF), copied to their reporting manager or head of department; people can see their own at any time under My overdue items. Completing or updating an item in ARS CMS takes it out of the next report. To ask about, correct or remove your information, contact the IT
          team at <MailLink address={CONTACT_EMAIL} />.
        </p>

        <h2>Changes</h2>
        <p>If this policy changes, the new version is published on this page with a new effective date.</p>

        <h2>Contact</h2>
        <p>
          {COMPANY}, IT team: <MailLink address={CONTACT_EMAIL} />. See also the <Link href="/terms" className="link">terms of use</Link>.
        </p>
      </Prose>
    </PublicPage>
  );
}
