import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { appBaseUrl } from "@/lib/http/app-url";
import { logError } from "@/lib/logging/logger";
import { loadWorkingCalendar } from "@/lib/db/repositories/calendar.repository";
import { getUserSetting } from "@/lib/db/repositories/user-settings.repository";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { emailDeps, EmailSendError, sendEmail } from "@/server/integrations/email/send";
import { getEmailConfig, getNumberSetting, getSettingValue } from "@/server/settings/values";
import { isWorkingDay } from "@/server/workflows/calendar";
import { notify } from "@/server/notifications/notify";
import { DND_SETTING, dndApplies, dndHolds, parseDnd } from "@/server/notifications/preferences";
import { collectOverdue } from "@/server/reports/overdue/collect";
import {
  buildSnapshot,
  ccFor,
  freeze,
  itemsFor,
  pdfFileName,
  reportDueDay,
  snapshotCounts,
  snapshotHash,
  snapshotKeys,
  subjectFor,
  type OverdueSnapshot,
  type PersonFacts,
} from "@/server/reports/overdue/model";
import { renderReportHtml, renderReportText } from "@/server/reports/overdue/render-html";
import { renderReportPdf } from "@/server/reports/overdue/render-pdf";
import { renderTeamPdf } from "@/server/reports/overdue/render-team-pdf";
import { createReportLink, purgeExpiredReportLinks } from "@/server/reports/overdue/links";
import { buildTeamSnapshot, directReports, individualVariables, managersAbove, SELF_BUTTON, TEAM_BUTTON, teamPdfFileName, teamSnapshotHash, teamVariables, type TeamMember, type TeamReach, type TeamSnapshot } from "@/server/reports/overdue/team";
import { getManagerMap } from "@/lib/db/repositories/admin-users.repository";
import { teamBelow } from "@/server/work/hierarchy";
import { TEAM_REPORT_SCOPE_WORDS, teamReportScopeOf } from "@/server/admin/team-report-scope";
import { getWhatsAppConfig } from "@/server/settings/values";
import { sendTemplateMessage } from "@/server/integrations/ceoitbox/client";
import { tryConsumeWhatsAppRateLimit } from "@/lib/db/repositories/whatsapp.repository";
import { directSendInput, type DirectWhatsApp } from "@/server/notifications/notify";
import type { OverdueItem } from "@/server/reports/overdue/model";

// v1.100.0 (D-519..D-529): the daily overdue report. One email per person per
// India working day (overdue_report_runs, unique day + person), TO the person
// with their reporting manager (else their department's head) in CC (D-525),
// the PDF attached when on, one in-app notice for the person and one for the
// person copied. Nothing overdue = nothing sent and nothing logged (D-527).
// The approval SLA ladder, the IT rules, task reminders and the other
// reminders keep running as before (D-528).

export const OVERDUE_EVENT = "OVERDUE_REPORT";
export const OVERDUE_COPY_EVENT = "OVERDUE_REPORT_COPY";
// v1.110.0 (D-640): the WhatsApp messages' own events (their in-app rows and deliveries).
export const OVERDUE_WHATSAPP_EVENT = "OVERDUE_REPORT_WHATSAPP";
export const OVERDUE_TEAM_EVENT = "OVERDUE_TEAM_REPORT";
export const OVERDUE_TEAM_PAGE = "/users/overdue?scope=team";
export const OVERDUE_PAGE = "/users/overdue";
export const OVERDUE_STUCK_MINUTES = 60;
export const OVERDUE_MAX_ATTEMPTS = 3;
const INTERRUPTED = "INTERRUPTED: the send stopped before finishing.";
export const LOGO_PATH = "/branding/ars-cms-logo-192.png";

export type OverdueChannel = "EMAIL" | "WHATSAPP" | "BOTH";
export interface OverdueSettings {
  on: boolean;
  hour: number;
  pdf: boolean;
  ccManager: boolean;
  // v1.110.0 (D-640): Email (default: nothing changes until switched), WhatsApp or Both.
  channel?: OverdueChannel;
  selfTemplate?: string;
  teamTemplate?: string;
}
export const DEFAULT_SELF_TEMPLATE = "ars_overdue_report_pdf_v1";
export const DEFAULT_TEAM_TEMPLATE = "ars_overdue_team_summary_v1";
export async function loadOverdueSettings(): Promise<OverdueSettings> {
  const [on, hour, pdf, cc, channel, selfTemplate, teamTemplate] = await Promise.all([
    getSettingValue("general.overdue_report"),
    getNumberSetting("general.overdue_report_hour").catch(() => 9),
    getSettingValue("general.overdue_report_pdf"),
    getSettingValue("general.overdue_report_cc_manager"),
    getSettingValue("general.overdue_report_channel").catch(() => null),
    getSettingValue("whatsapp.overdue_template").catch(() => null),
    getSettingValue("whatsapp.overdue_team_template").catch(() => null),
  ]);
  return {
    on: on === "ON",
    hour: Math.min(12, Math.max(5, hour)),
    pdf: pdf !== "OFF",
    ccManager: cc !== "OFF",
    channel: channel === "WHATSAPP" || channel === "BOTH" ? channel : "EMAIL",
    selfTemplate: selfTemplate || DEFAULT_SELF_TEMPLATE,
    teamTemplate: teamTemplate || DEFAULT_TEAM_TEMPLATE,
  };
}
export const emailOn = (settings: OverdueSettings) => (settings.channel ?? "EMAIL") !== "WHATSAPP";
export const whatsAppOn = (settings: OverdueSettings) => settings.channel === "WHATSAPP" || settings.channel === "BOTH";

let logoBytes: Promise<Uint8Array | null> | null = null;
export const reportLogo = () => (logoBytes ??= readFile(path.join(process.cwd(), "public", ...LOGO_PATH.split("/").filter(Boolean))).then((bytes) => new Uint8Array(bytes)).catch(() => null));
export const emailLogoUrl = () => `${appBaseUrl().replace(/\/$/, "")}${LOGO_PATH}`;

type Row = RowDataPacket & Record<string, unknown>;
export async function loadPeople(ids: readonly number[]): Promise<Map<number, PersonFacts>> {
  const out = new Map<number, PersonFacts>();
  if (ids.length === 0) return out;
  const [rows] = await getDbPool().query<Row[]>(
    `SELECT u.id, u.name, u.email, u.active, u.team_report_scope,
            m.id AS m_id, m.name AS m_name, m.email AS m_email, m.active AS m_active,
            h.id AS h_id, h.name AS h_name, h.email AS h_email, h.active AS h_active
     FROM users u
     LEFT JOIN users m ON m.id = u.reporting_manager_id
     LEFT JOIN departments d ON d.id = u.department_id AND d.active = TRUE
     LEFT JOIN users h ON h.id = d.hod_user_id
     WHERE u.id IN (?)`,
    [[...ids]],
  );
  for (const row of rows) {
    const who = (prefix: "m" | "h") => (row[`${prefix}_id`] ? { id: Number(row[`${prefix}_id`]), name: String(row[`${prefix}_name`]), email: row[`${prefix}_email`] ? String(row[`${prefix}_email`]) : null, active: Boolean(row[`${prefix}_active`]) } : null);
    out.set(Number(row.id), { id: Number(row.id), name: String(row.name), email: row.email ? String(row.email) : null, active: Boolean(row.active), manager: who("m"), hod: who("h"), teamReportScope: teamReportScopeOf(row.team_report_scope) });
  }
  return out;
}

// One person's report now (the preview and the personal page): the same
// collector, rules and snapshot as the daily run.
export async function buildPersonReport(userId: number, now = new Date(), settings?: OverdueSettings): Promise<{ person: PersonFacts | null; snapshot: OverdueSnapshot | null }> {
  const options = settings ?? (await loadOverdueSettings());
  const people = await loadPeople([userId]);
  const person = people.get(userId) ?? null;
  if (!person) return { person: null, snapshot: null };
  const items = itemsFor(await collectOverdue(now, [userId]), userId);
  const snapshot = buildSnapshot({ recipient: { id: person.id, name: person.name }, cc: ccFor(person, options.ccManager), items, now, baseUrl: appBaseUrl() });
  return { person, snapshot: snapshot ? freeze(snapshot) : null };
}

// ---- the team report (v1.110.0, D-641; per-person scope since v1.113.0, D-663, D-664) -------
// The recipient's setting "Team reports cover" (users.team_report_scope):
// DIRECT (the default): the manager's direct reports, the people whose
// reporting manager is them (one level). WHOLE_TEAM: everyone below them at
// every level (D-538, the same teamBelow as Analytics "My team"). Active
// people only, each with their reporting manager's name. The manager is not
// in it (their own items are in their own report).
export async function loadTeamMembers(managerId: number, managerOf?: ReadonlyMap<number, number | null>, known?: ReadonlyMap<number, PersonFacts>, reach: TeamReach = "DIRECT"): Promise<TeamMember[]> {
  const map = managerOf ?? (await getManagerMap());
  const ids = reach === "WHOLE_TEAM" ? teamBelow(map, managerId) : directReports(map, managerId);
  if (ids.length === 0) return [];
  const missing = ids.filter((id) => !known?.has(id));
  const loaded = missing.length ? await loadPeople(missing) : new Map<number, PersonFacts>();
  const out: TeamMember[] = [];
  for (const id of ids) {
    const person = known?.get(id) ?? loaded.get(id);
    if (!person || !person.active) continue; // inactive people get no report (TD-066)
    out.push({ id, name: person.name, reportsTo: person.manager?.name ?? null });
  }
  return out;
}

// The team report now (the page and the previews): the same collector, rules
// and per-person snapshots as the daily run. Null = nobody in the team has anything overdue.
// `reach` omitted = the manager's own setting (D-664), as the daily run uses.
export async function buildTeamReport(managerId: number, now = new Date(), requested?: TeamReach): Promise<{ manager: PersonFacts | null; members: TeamMember[]; team: TeamSnapshot | null; reach: TeamReach }> {
  const manager = (await loadPeople([managerId])).get(managerId) ?? null;
  const reach: TeamReach = requested ?? manager?.teamReportScope ?? "DIRECT";
  if (!manager) return { manager: null, members: [], team: null, reach };
  const members = await loadTeamMembers(managerId, undefined, undefined, reach);
  if (members.length === 0) return { manager, members, team: null, reach };
  const items = await collectOverdue(now, members.map((member) => member.id));
  const team = buildTeamSnapshot({ manager: { id: manager.id, name: manager.name }, members, items, now, baseUrl: appBaseUrl(), reach });
  return { manager, members, team: team ? freeze(team) : null, reach };
}

// Does anyone (active) report to this person? (Shows the "My team" tab.)
export async function hasReports(userId: number): Promise<boolean> {
  const [rows] = await getDbPool().query<Row[]>("SELECT 1 FROM users WHERE reporting_manager_id = ? AND active = TRUE AND id <> ? LIMIT 1", [userId, userId]);
  return rows.length > 0;
}

export async function renderTeamReportPdf(team: TeamSnapshot): Promise<Uint8Array> {
  return renderTeamPdf(team, await reportLogo());
}

export interface RenderedReport {
  html: string;
  text: string;
  pdf: Uint8Array | null;
}
export async function renderReport(snapshot: OverdueSnapshot, withPdf: boolean, logoUrl = emailLogoUrl()): Promise<RenderedReport> {
  return { html: renderReportHtml(snapshot, { logoUrl }), text: renderReportText(snapshot), pdf: withPdf ? await renderReportPdf(snapshot, await reportLogo()) : null };
}

// D-528 (v1.57.6 pattern): a send left SENDING for over an hour (the process
// stopped) is closed as FAILED, so the next run that day can try it again.
export async function recoverStuckOverdueRuns(): Promise<number> {
  const [result] = await getDbPool().query<ResultSetHeader>(
    "UPDATE overdue_report_runs SET status = 'FAILED', note = ? WHERE status = 'SENDING' AND updated_at < DATE_SUB(CURRENT_TIMESTAMP, INTERVAL ? MINUTE)",
    [INTERRUPTED, OVERDUE_STUCK_MINUTES],
  );
  return result.affectedRows;
}

// Claims the person's report for the day: a new row, or (D-519) a FAILED one
// tried again while it has tries left. Returns the attempt number, or null.
async function claim(day: string, userId: number): Promise<number | null> {
  const db = getDbPool();
  const [inserted] = await db.query<ResultSetHeader>("INSERT IGNORE INTO overdue_report_runs (run_day, user_id) VALUES (?, ?)", [day, userId]);
  if (inserted.affectedRows === 1) return 1;
  const [again] = await db.query<ResultSetHeader>(
    "UPDATE overdue_report_runs SET status = 'SENDING', attempts = attempts + 1, note = NULL WHERE run_day = ? AND user_id = ? AND status = 'FAILED' AND attempts < ?",
    [day, userId, OVERDUE_MAX_ATTEMPTS],
  );
  if (again.affectedRows !== 1) return null;
  const [[row]] = await db.query<Row[]>("SELECT attempts FROM overdue_report_runs WHERE run_day = ? AND user_id = ?", [day, userId]);
  return Number(row?.attempts ?? 2);
}

export type OverdueStepResult = Record<string, number | string>;

export async function runOverdueReport(now = new Date()): Promise<OverdueStepResult> {
  const settings = await loadOverdueSettings();
  if (!settings.on) return { overdueReport: "off" };
  const recovered = await recoverStuckOverdueRuns();
  const calendar = await loadWorkingCalendar();
  const day = reportDueDay(now, settings.hour, { isWorkingDay: (date) => isWorkingDay(date, calendar) });
  if (!day) return recovered ? { overdueReport: "not due", recovered } : { overdueReport: "not due" };

  const all = await collectOverdue(now);
  const owners = [...new Set(all.flatMap((item) => item.ownerIds))].sort((a, b) => a - b);
  const people = await loadPeople(owners);
  const result: OverdueStepResult & Record<"people" | "sent" | "copied" | "skipped" | "failed" | "retried" | "items" | "recovered", number> = { overdueReport: day, people: 0, sent: 0, copied: 0, skipped: 0, failed: 0, retried: 0, items: 0, recovered };
  if (!emailOn(settings)) result.channel = settings.channel ?? "EMAIL";
  const db = getDbPool();
  const base = appBaseUrl();

  for (const userId of owners) {
    const person = people.get(userId);
    if (!person || !person.active) continue; // inactive people get nothing (TD-066)
    result.people += 1;
    const items = itemsFor(all, userId);
    const cc = ccFor(person, settings.ccManager);
    const built = buildSnapshot({ recipient: { id: person.id, name: person.name }, cc, items, now, baseUrl: base });
    if (!built) continue; // D-527: nothing to report
    const snapshot = freeze(built);
    const attempt = await claim(day, userId);
    if (attempt === null) continue; // already sent (or being sent) today
    if (attempt > 1) result.retried += 1;
    const keys = snapshotKeys(snapshot);
    const facts = {
      item_count: snapshot.total,
      counts_json: JSON.stringify(snapshotCounts(snapshot)),
      keys_json: JSON.stringify(keys),
      snapshot_hash: snapshotHash(snapshot),
      cc_user_id: cc?.id ?? null,
      cc_kind: cc?.kind ?? null,
    };
    const finish = (status: "SENT" | "FAILED" | "SKIPPED", extra: Record<string, unknown> = {}) =>
      db.query("UPDATE overdue_report_runs SET ? WHERE run_day = ? AND user_id = ? AND status = 'SENDING' AND attempts = ?", [{ status, ...facts, ...extra }, day, userId, attempt]);
    try {
      // D-526: Do not disturb holds the email the way notify does (the in-app notice still comes).
      const dnd = parseDnd(await getUserSetting(userId, DND_SETTING).catch(() => null));
      const quiet = dndApplies(OVERDUE_EVENT) && dndHolds(dnd, now);
      let emailed = false;
      if (!emailOn(settings)) {
        // v1.110.0 (D-640): channel WhatsApp: no email; the in-app notice still comes.
        await finish("SKIPPED", { note: "CHANNEL_WHATSAPP" });
      } else if (quiet || !person.email) {
        await finish("SKIPPED", { note: quiet ? "DO_NOT_DISTURB" : "NO_EMAIL_ADDRESS" });
        result.skipped += 1;
      } else {
        const rendered = await renderReport(snapshot, settings.pdf);
        const ccAddress = cc ? (cc.kind === "MANAGER" ? person.manager?.email : person.hod?.email) : null;
        await sendEmail(
          await getEmailConfig(),
          {
            to: person.email,
            ...(ccAddress ? { cc: [ccAddress] } : {}),
            subject: subjectFor(snapshot),
            text: rendered.text,
            html: rendered.html,
            ...(rendered.pdf ? { attachments: [{ filename: pdfFileName(snapshot), content: rendered.pdf }] } : {}),
            idempotencyKey: `ars-overdue-${day}-u${userId}`,
          },
          emailDeps(),
        );
        await finish("SENT", { pdf_attached: Boolean(rendered.pdf) });
        emailed = true;
        result.sent += 1;
        if (cc) result.copied += 1;
      }
      result.items += snapshot.total;
      // D-526: one short in-app notice for the person, one for the person copied.
      await notify({
        eventType: OVERDUE_EVENT,
        userId,
        title: `Your overdue report: ${snapshot.total} item${snapshot.total === 1 ? "" : "s"}`,
        message: `${snapshot.sections.map((section) => `${section.title} ${section.count}`).join(", ")}. Open the report to see each one.`,
        deepLink: OVERDUE_PAGE,
        email: null,
        whatsappVariables: null,
      });
      if (cc && emailed) {
        await notify({
          eventType: OVERDUE_COPY_EVENT,
          userId: cc.id,
          title: `Overdue report for ${person.name}: ${snapshot.total} item${snapshot.total === 1 ? "" : "s"}`,
          message: `You were copied on ${person.name}'s daily overdue report (${snapshot.sections.map((section) => `${section.title} ${section.count}`).join(", ")}).`,
          deepLink: `${OVERDUE_PAGE}?for=${userId}`,
          email: null,
          whatsappVariables: null,
        });
      }
    } catch (error) {
      result.failed += 1;
      logError("daily overdue report failed", error, { userId });
      // A send whose outcome is unknown is never tried again (no second copy).
      const unconfirmed = error instanceof EmailSendError && error.code === "EMAIL_UNCONFIRMED";
      const note = error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 500) : "Failed";
      await finish("FAILED", { note, ...(unconfirmed ? { attempts: OVERDUE_MAX_ATTEMPTS } : {}) }).catch(() => undefined);
    }
  }
  if (whatsAppOn(settings)) Object.assign(result, await runOverdueWhatsApp(now, day, all, people, settings));
  return result;
}

// ---- the WhatsApp messages (v1.110.0, D-640..D-645) ------------------------------------------
// After the email loop, from the SAME collected items: each active person with
// something overdue gets their own PDF (template whatsapp.overdue_template);
// each active manager with anyone overdue below them (all levels) gets ONE
// team PDF (whatsapp.overdue_team_template). Once per India day, person and
// kind (overdue_whatsapp_runs). Each message is a notification delivery, so
// preferences, Do not disturb, the WhatsApp number, the send limit, retries,
// receipts and the delivery log work as for every other WhatsApp message.
export const WHATSAPP_LANGUAGE = "en";

async function claimWhatsApp(day: string, userId: number, kind: "SELF" | "TEAM"): Promise<boolean> {
  const db = getDbPool();
  const [inserted] = await db.query<ResultSetHeader>("INSERT IGNORE INTO overdue_whatsapp_runs (run_day, user_id, kind) VALUES (?, ?, ?)", [day, userId, kind]);
  if (inserted.affectedRows === 1) return true;
  // A claim left SENDING for over an hour (the process stopped before the send) is taken again.
  const [again] = await db.query<ResultSetHeader>(
    "UPDATE overdue_whatsapp_runs SET status = 'SENDING', note = 'RECLAIMED' WHERE run_day = ? AND user_id = ? AND kind = ? AND status = 'SENDING' AND updated_at < DATE_SUB(CURRENT_TIMESTAMP, INTERVAL ? MINUTE)",
    [day, userId, kind, OVERDUE_STUCK_MINUTES],
  );
  return again.affectedRows === 1;
}

export interface WhatsAppReport {
  kind: "SELF" | "TEAM";
  userId: number;
  day: string;
  pdf: Uint8Array;
  fileName: string;
  hash: string;
  people: number;
  items: number;
  variables: string[];
  button: string;
  template: string;
  title: string;
  message: string;
}

// The message for a report: its PDF behind a 48-hour link, its values and button.
export async function whatsAppMessageFor(report: WhatsAppReport, now: Date): Promise<DirectWhatsApp> {
  const link = await createReportLink({ userId: report.userId, kind: report.kind, day: report.day, fileName: report.fileName, pdf: report.pdf, snapshotHash: report.hash, now });
  return { templateName: report.template, language: WHATSAPP_LANGUAGE, variables: report.variables, headerDocument: { link: link.url, filename: report.fileName }, buttonVariables: [report.button] };
}

export async function selfWhatsAppReport(snapshot: OverdueSnapshot, items: readonly OverdueItem[], now: Date, settings: OverdueSettings): Promise<WhatsAppReport> {
  return {
    kind: "SELF",
    userId: snapshot.recipient.id,
    day: snapshot.day,
    pdf: await renderReportPdf(snapshot, await reportLogo()),
    fileName: pdfFileName(snapshot),
    hash: snapshotHash(snapshot),
    people: 1,
    items: snapshot.total,
    variables: individualVariables(snapshot, items, now),
    button: SELF_BUTTON,
    template: settings.selfTemplate ?? DEFAULT_SELF_TEMPLATE,
    title: `Your overdue report on WhatsApp: ${snapshot.total} item${snapshot.total === 1 ? "" : "s"}`,
    message: "Sent to your WhatsApp with the PDF of your overdue items.",
  };
}

export async function teamWhatsAppReport(team: TeamSnapshot, settings: OverdueSettings): Promise<WhatsAppReport> {
  const count = team.people.length;
  return {
    kind: "TEAM",
    userId: team.manager.id,
    day: team.day,
    pdf: await renderTeamReportPdf(team),
    fileName: teamPdfFileName(team),
    hash: teamSnapshotHash(team),
    people: count,
    items: team.total,
    variables: teamVariables(team),
    button: TEAM_BUTTON,
    template: settings.teamTemplate ?? DEFAULT_TEAM_TEMPLATE,
    title: `Your team's overdue items: ${count} ${count === 1 ? "person" : "people"}, ${team.total} item${team.total === 1 ? "" : "s"}`,
    message: `${count === 1 ? "One person" : `${count} people`} in your team (${TEAM_REPORT_SCOPE_WORDS[team.reach]}) ${count === 1 ? "has" : "have"} overdue items; ${team.top?.name ?? "-"} has the most (${team.top?.total ?? 0}). Open the team view to follow up.`,
  };
}

export type WhatsAppOutcome = "SENT" | "FAILED" | "SKIPPED" | "CLAIMED";

async function sendWhatsAppReport(report: WhatsAppReport, now: Date): Promise<WhatsAppOutcome> {
  if (!(await claimWhatsApp(report.day, report.userId, report.kind))) return "CLAIMED";
  const db = getDbPool();
  const finish = (status: "SENT" | "FAILED" | "SKIPPED", extra: Record<string, unknown> = {}) =>
    db.query("UPDATE overdue_whatsapp_runs SET ? WHERE run_day = ? AND user_id = ? AND kind = ?", [{ status, people_count: report.people, item_count: report.items, snapshot_hash: report.hash, ...extra }, report.day, report.userId, report.kind]);
  try {
    const message = await whatsAppMessageFor(report, now);
    const summary = await notify({
      eventType: report.kind === "SELF" ? OVERDUE_WHATSAPP_EVENT : OVERDUE_TEAM_EVENT,
      userId: report.userId,
      title: report.title,
      message: report.message,
      deepLink: report.kind === "SELF" ? OVERDUE_PAGE : OVERDUE_TEAM_PAGE,
      email: null,
      whatsappVariables: null,
      whatsappMessage: message,
      // The person's own notice comes with the daily report already; this row is a record.
      inAppRead: report.kind === "SELF",
    });
    const outcome = summary.whatsapp?.status ?? "SKIPPED";
    const note = summary.whatsapp?.code ?? (summary.inactive ? "INACTIVE" : summary.whatsapp ? null : "NOT_RECORDED");
    await finish(outcome, { note, notification_id: summary.notificationId ?? null });
    return outcome;
  } catch (error) {
    logError("overdue WhatsApp failed", error, { userId: report.userId, kind: report.kind });
    await finish("FAILED", { note: error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 500) : "Failed" }).catch(() => undefined);
    return "FAILED";
  }
}

export async function runOverdueWhatsApp(now: Date, day: string, all: readonly OverdueItem[], people: Map<number, PersonFacts>, settings: OverdueSettings): Promise<Record<string, number>> {
  const out = { waSent: 0, waFailed: 0, waSkipped: 0, waTeams: 0, waTeamSent: 0, waTeamFailed: 0, waTeamSkipped: 0, linksPurged: 0 };
  out.linksPurged = await purgeExpiredReportLinks(now).catch(() => 0);
  const base = appBaseUrl();
  const activeOwners: number[] = [];
  for (const [userId, person] of [...people.entries()].sort((a, b) => a[0] - b[0])) {
    if (!person.active) continue;
    const items = itemsFor(all, userId);
    const snapshot = buildSnapshot({ recipient: { id: person.id, name: person.name }, cc: ccFor(person, settings.ccManager), items, now, baseUrl: base });
    if (!snapshot) continue;
    activeOwners.push(userId);
    const outcome = await sendWhatsAppReport(await selfWhatsAppReport(freeze(snapshot), items, now, settings), now);
    if (outcome === "SENT") out.waSent += 1;
    else if (outcome === "FAILED") out.waFailed += 1;
    else if (outcome === "SKIPPED") out.waSkipped += 1;
  }
  const managerOf = await getManagerMap();
  // D-664: every manager above someone with items is a candidate; each one's team follows their
  // own setting (DIRECT: direct reports, D-663; WHOLE_TEAM: the whole line, D-538), so a DIRECT
  // manager whose direct reports have nothing overdue gets no summary.
  const managers = managersAbove(activeOwners, managerOf);
  const managerFacts = await loadPeople(managers.filter((id) => !people.has(id)));
  const known = new Map<number, PersonFacts>([...people, ...managerFacts]);
  for (const managerId of managers) {
    const manager = known.get(managerId);
    if (!manager || !manager.active) continue;
    const reach: TeamReach = manager.teamReportScope ?? "DIRECT";
    const members = await loadTeamMembers(managerId, managerOf, known, reach);
    const team = buildTeamSnapshot({ manager: { id: manager.id, name: manager.name }, members, items: all, now, baseUrl: base, reach });
    if (!team) continue; // D-641/D-664: nothing is sent when nobody in their team has anything overdue
    out.waTeams += 1;
    const outcome = await sendWhatsAppReport(await teamWhatsAppReport(freeze(team), settings), now);
    if (outcome === "SENT") out.waTeamSent += 1;
    else if (outcome === "FAILED") out.waTeamFailed += 1;
    else if (outcome === "SKIPPED") out.waTeamSkipped += 1;
  }
  return out;
}

// ---- Super Admin: a WhatsApp preview to their own number (v1.110.0) ------------------------------
// The person's message (SELF) or a manager's team summary (TEAM), built as
// today's run would, sent ONLY to the Super Admin's own WhatsApp number
// (nothing to the person, no run row, no notification). Audited. This is how
// the template names and the header / button fields are checked (TD-120).
export async function sendWhatsAppPreviewToSelf(superAdmin: { id: number; whatsappNumber: string | null; sessionId?: string | null }, personId: number, kind: "SELF" | "TEAM", now = new Date()): Promise<{ ok: boolean; message: string }> {
  const settings = await loadOverdueSettings();
  let report: WhatsAppReport | null = null;
  let who = "";
  if (kind === "SELF") {
    const { person, snapshot } = await buildPersonReport(personId, now, settings);
    if (!person) return { ok: false, message: "That person wasn't found." };
    who = person.name;
    if (snapshot) report = await selfWhatsAppReport(snapshot, itemsFor(await collectOverdue(now, [personId]), personId), now, settings);
  } else {
    const { manager, team } = await buildTeamReport(personId, now);
    if (!manager) return { ok: false, message: "That person wasn't found." };
    who = manager.name;
    if (team) report = await teamWhatsAppReport(team, settings);
  }
  await recordAudit({ actorUserId: superAdmin.id, action: "OVERDUE_REPORT_PREVIEW", entityType: "USER", entityId: personId, sessionId: superAdmin.sessionId ?? null, metadata: { channel: "WHATSAPP", kind, items: report?.items ?? 0 } });
  if (!report) return { ok: false, message: kind === "SELF" ? `${who} has nothing overdue now, so no message would be sent.` : `Nobody in ${who}'s team has anything overdue now, so no team summary would be sent.` };
  if (!superAdmin.whatsappNumber) return { ok: false, message: "Your account has no WhatsApp number. Add it to your profile first." };
  const message = await whatsAppMessageFor({ ...report, userId: superAdmin.id }, now);
  await sendTemplateMessage(await getWhatsAppConfig(), directSendInput(superAdmin.whatsappNumber, message, `ars-owp-${Date.now().toString(36)}`), { fetch, tryConsumeRateLimit: tryConsumeWhatsAppRateLimit });
  return { ok: true, message: `Preview of ${kind === "SELF" ? `${who}'s overdue report` : `${who}'s team summary`} (${report.items} item${report.items === 1 ? "" : "s"}) sent to your WhatsApp with template ${message.templateName}.` };
}

// ---- Super Admin: Send me a preview (D-520) ------------------------------------------------
// Built for any person, sent ONLY to the Super Admin's own address (no CC, no
// in-app notice, nothing in the run log). Audited.
export async function sendPreviewToSelf(superAdmin: { id: number; email: string; sessionId?: string | null }, personId: number, now = new Date()): Promise<{ ok: true; message: string } | { ok: false; message: string }> {
  const settings = await loadOverdueSettings();
  const { person, snapshot } = await buildPersonReport(personId, now, settings);
  if (!person) return { ok: false, message: "That person wasn't found." };
  await recordAudit({ actorUserId: superAdmin.id, action: "OVERDUE_REPORT_PREVIEW", entityType: "USER", entityId: personId, sessionId: superAdmin.sessionId ?? null, metadata: { channel: "EMAIL", items: snapshot?.total ?? 0 } });
  if (!snapshot) return { ok: false, message: `${person.name} has nothing overdue now, so no report would be sent.` };
  const rendered = await renderReport(snapshot, settings.pdf);
  await sendEmail(
    await getEmailConfig(),
    {
      to: superAdmin.email,
      subject: `[Preview] ${subjectFor(snapshot)} – ${person.name}`,
      text: rendered.text,
      html: rendered.html,
      ...(rendered.pdf ? { attachments: [{ filename: pdfFileName(snapshot), content: rendered.pdf }] } : {}),
    },
    emailDeps(),
  );
  return { ok: true, message: `Preview of ${person.name}'s report (${snapshot.total} item${snapshot.total === 1 ? "" : "s"}) sent to ${superAdmin.email}.` };
}

// ---- who may open a person's report in the app (D-529) ----------------------------------------
// The person; their reporting manager; the head of their department (the
// people the email copies). Everyone else gets nothing.
export async function mayViewReportOf(viewerId: number, personId: number): Promise<boolean> {
  if (viewerId === personId) return true;
  const [rows] = await getDbPool().query<Row[]>(
    `SELECT 1 FROM users u LEFT JOIN departments d ON d.id = u.department_id
     WHERE u.id = ? AND (u.reporting_manager_id = ? OR d.hod_user_id = ?) LIMIT 1`,
    [personId, viewerId, viewerId],
  );
  return rows.length > 0;
}

// The Super Admin's preview picker: active people, by name.
export async function listPreviewPeople(): Promise<{ id: number; label: string }[]> {
  const [rows] = await getDbPool().query<Row[]>("SELECT id, name, login_id FROM users WHERE active = TRUE ORDER BY name, id LIMIT 2000");
  return rows.map((row) => ({ id: Number(row.id), label: `${String(row.name)} (${String(row.login_id)})` }));
}
