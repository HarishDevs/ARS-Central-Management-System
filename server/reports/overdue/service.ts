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

// v1.100.0 (D-519..D-529): the daily overdue report. One email per person per
// India working day (overdue_report_runs, unique day + person), TO the person
// with their reporting manager (else their department's head) in CC (D-525),
// the PDF attached when on, one in-app notice for the person and one for the
// person copied. Nothing overdue = nothing sent and nothing logged (D-527).
// The approval SLA ladder, the IT rules, task reminders and the other
// reminders keep running as before (D-528).

export const OVERDUE_EVENT = "OVERDUE_REPORT";
export const OVERDUE_COPY_EVENT = "OVERDUE_REPORT_COPY";
export const OVERDUE_PAGE = "/users/overdue";
export const OVERDUE_STUCK_MINUTES = 60;
export const OVERDUE_MAX_ATTEMPTS = 3;
const INTERRUPTED = "INTERRUPTED: the send stopped before finishing.";
export const LOGO_PATH = "/branding/ars-cms-logo-192.png";

export interface OverdueSettings {
  on: boolean;
  hour: number;
  pdf: boolean;
  ccManager: boolean;
}
export async function loadOverdueSettings(): Promise<OverdueSettings> {
  const [on, hour, pdf, cc] = await Promise.all([
    getSettingValue("general.overdue_report"),
    getNumberSetting("general.overdue_report_hour").catch(() => 9),
    getSettingValue("general.overdue_report_pdf"),
    getSettingValue("general.overdue_report_cc_manager"),
  ]);
  return { on: on === "ON", hour: Math.min(12, Math.max(5, hour)), pdf: pdf !== "OFF", ccManager: cc !== "OFF" };
}

let logoBytes: Promise<Uint8Array | null> | null = null;
export const reportLogo = () => (logoBytes ??= readFile(path.join(process.cwd(), "public", ...LOGO_PATH.split("/").filter(Boolean))).then((bytes) => new Uint8Array(bytes)).catch(() => null));
export const emailLogoUrl = () => `${appBaseUrl().replace(/\/$/, "")}${LOGO_PATH}`;

type Row = RowDataPacket & Record<string, unknown>;
export async function loadPeople(ids: readonly number[]): Promise<Map<number, PersonFacts>> {
  const out = new Map<number, PersonFacts>();
  if (ids.length === 0) return out;
  const [rows] = await getDbPool().query<Row[]>(
    `SELECT u.id, u.name, u.email, u.active,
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
    out.set(Number(row.id), { id: Number(row.id), name: String(row.name), email: row.email ? String(row.email) : null, active: Boolean(row.active), manager: who("m"), hod: who("h") });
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
  const result = { overdueReport: day, people: 0, sent: 0, copied: 0, skipped: 0, failed: 0, retried: 0, items: 0, recovered };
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
      if (quiet || !person.email) {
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
  return result;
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
