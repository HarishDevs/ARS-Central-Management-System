import "server-only";
import {
  createDelivery,
  createNotification,
  findRecipient,
  type NotificationRecipient,
} from "@/lib/db/repositories/notifications.repository";
import { findActiveTemplate, tryConsumeWhatsAppRateLimit, type ActiveTemplate } from "@/lib/db/repositories/whatsapp.repository";
import { sendTemplateMessage, CeoitboxError, type SendTemplateInput } from "@/server/integrations/ceoitbox/client";
import { emailDeps, failedProvider, sendEmail, EmailSendError, type EmailProvider } from "@/server/integrations/email/send";
import { getEmailConfig, getWhatsAppConfig } from "@/server/settings/values";
import { logError } from "@/lib/logging/logger";
import { whatsappValue } from "@/server/notifications/templates";
import { isRetryableCode, retryDelayMinutes } from "@/server/notifications/retry-policy";
import { channelWanted, dndApplies, dndHolds, DND_SETTING, NO_DND, parseDnd, type DoNotDisturb } from "@/server/notifications/preferences";
import { getUserSetting } from "@/lib/db/repositories/user-settings.repository";
import { markNotificationRead } from "@/lib/db/repositories/notifications.repository";
import { loadOptOuts } from "@/lib/db/repositories/preferences.repository";
import type { EntityRef } from "@/server/notifications/categories";
import { queuePushForNotification } from "@/server/push/service";
import { queueIdFrom } from "@/server/integrations/email/diagnostics";
import { plainTextAnywhere } from "@/lib/richtext/text";
import { containsEditorHtml } from "@/lib/richtext/detect";
import { composeEmail } from "@/lib/richtext/email";
import { appBaseUrl } from "@/lib/http/app-url";

// Notification hub (F-40, P1-40..P1-47). One call = one event for one
// recipient: an in-app row plus one delivery per channel (email + WhatsApp,
// D-008). It NEVER throws — a delivery failure must never undo or block the
// business action that triggered it.
export interface NotifyInput {
  eventType: string;
  userId: number;
  title: string;
  message: string;
  deepLink?: string | null;
  entity?: EntityRef | null; // v1.9.0: the record it is about (else read from the link)
  // v1.114.0: `html` (optional) is the formatted body (lib/richtext/email.ts);
  // `text` stays the plain-text alternative and is always sent.
  email: { subject: string; text: string; html?: string } | null;
  // Values by variable_key; mapped to the template's positional {{n}} slots.
  whatsappVariables: Record<string, string> | null;
  priority?: "NORMAL" | "HIGH"; // D-252: IT's notices; others follow their kind
  broadcastId?: number | null; // D-252: sent from Admin → Notifications
  // v1.110.0 (D-643): a WhatsApp message whose template is named by the caller
  // (a setting), with its values in order, a DOCUMENT header and URL button
  // values. Used instead of the event's registered template; the same
  // preferences, Do not disturb, number check, rate limit, delivery log,
  // retries and receipts apply.
  whatsappMessage?: DirectWhatsApp | null;
  // v1.110.0: the in-app row is a record only (stored as read, no alert).
  inAppRead?: boolean;
}

// v1.114.0: a long text may be rich HTML (lib/richtext). In-app rows, push,
// WhatsApp values and the plain-text email part are always plain text, so a
// value that reaches here with the editor's markup is turned into text (a
// safety net: the message builders already pass plain text).
const emailOrigin = () => {
  try {
    return appBaseUrl();
  } catch {
    return "";
  }
};
export function plainNotifyInput(input: NotifyInput): NotifyInput {
  const clean = (value: string) => plainTextAnywhere(value);
  return {
    ...input,
    title: clean(input.title),
    message: clean(input.message),
    // A rich value inside the email text: the email gets a formatted HTML
    // part as well (lib/richtext/email.ts composeEmail).
    email: input.email ? (input.email.html || !containsEditorHtml(input.email.text) ? { ...input.email, subject: clean(input.email.subject), text: clean(input.email.text) } : { subject: clean(input.email.subject), ...composeEmail(input.email.text, emailOrigin()) }) : null,
    whatsappVariables: input.whatsappVariables ? Object.fromEntries(Object.entries(input.whatsappVariables).map(([key, value]) => [key, typeof value === "string" ? clean(value) : value])) : null,
    whatsappMessage: input.whatsappMessage ? { ...input.whatsappMessage, variables: input.whatsappMessage.variables.map((value) => clean(value)) } : input.whatsappMessage,
  };
}

export interface DirectWhatsApp {
  templateName: string;
  language: string;
  variables: string[];
  headerDocument?: { link: string; filename: string } | null;
  buttonVariables?: string[] | null;
}

// The provider request for a direct message (also rebuilt by the retry runner from the stored payload).
export function directSendInput(to: string, message: DirectWhatsApp, reference: string): SendTemplateInput {
  return {
    to,
    templateName: message.templateName,
    language: message.language,
    templateVariables: message.variables.map((value) => whatsappValue(value)),
    userMessageId: reference,
    ...(message.headerDocument ? { headerDocument: message.headerDocument } : {}),
    ...(message.buttonVariables?.length ? { buttonVariables: message.buttonVariables } : {}),
  };
}

export interface NotifyDeps {
  findRecipient: (userId: number) => Promise<NotificationRecipient | null>;
  createNotification: typeof createNotification;
  createDelivery: typeof createDelivery;
  findActiveTemplate: (eventType: string) => Promise<ActiveTemplate | null>;
  sendWhatsApp: (to: string, template: ActiveTemplate, variables: string[], reference: string) => Promise<{ waMessageId: string }>;
  // v1.110.0 (D-643): a direct message (template named by the caller). Optional for tests.
  sendWhatsAppDirect?: (to: string, message: DirectWhatsApp, reference: string) => Promise<{ waMessageId: string }>;
  // D-243: idempotencyKey goes to Resend, so a repeat of this send isn't delivered twice.
  sendEmail: (to: string, subject: string, text: string, idempotencyKey: string, html?: string) => Promise<{ id: string | null; provider?: EmailProvider; receipt?: string }>;
  // D-243: "Retries for a failed send"; 0 = no retry. Optional for tests (3).
  retryLimit?: () => Promise<number>;
  // #6: the person's "off" choices (GROUP:CHANNEL). Optional for tests.
  loadOptOuts?: (userId: number) => Promise<Set<string>>;
  // D-231: Do not disturb, and the app alert switched off. Optional for tests.
  loadDnd?: (userId: number) => Promise<DoNotDisturb>;
  markRead?: (notificationId: number) => Promise<void>;
  // D-252: queue a phone/desktop notification per device (null = push off or
  // no devices). Optional for tests.
  queuePush?: typeof queuePushForNotification;
  now?: () => Date;
}

// D-243: the settings default when the limit can't be read.
const DEFAULT_RETRY_LIMIT = 3;

export interface NotifyOptions {
  // D-243: a stable reference for this message (e.g. "ars-o12" for outbox row
  // 12). It names the WhatsApp userMessageId and the email idempotency key, so
  // sending the same message again is recognised. Default: "ars-n<notification id>".
  reference?: string;
}

const defaultDeps: NotifyDeps = {
  loadOptOuts: (userId) => loadOptOuts(userId),
  loadDnd: async (userId) => parseDnd(await getUserSetting(userId, DND_SETTING)),
  markRead: (notificationId) => markNotificationRead(notificationId),
  queuePush: (input) => queuePushForNotification(input),
  findRecipient,
  createNotification,
  createDelivery,
  findActiveTemplate: (eventType) => findActiveTemplate(eventType),
  retryLimit: async () => (await getWhatsAppConfig()).retryLimit,
  async sendWhatsApp(to, template, variables, reference) {
    const config = await getWhatsAppConfig();
    const result = await sendTemplateMessage(
      config,
      { to, templateName: template.providerName, language: template.language, templateVariables: variables, userMessageId: reference },
      { fetch, tryConsumeRateLimit: tryConsumeWhatsAppRateLimit },
    );
    return { waMessageId: result.waMessageId };
  },
  async sendWhatsAppDirect(to, message, reference) {
    const result = await sendTemplateMessage(await getWhatsAppConfig(), directSendInput(to, message, reference), { fetch, tryConsumeRateLimit: tryConsumeWhatsAppRateLimit });
    return { waMessageId: result.waMessageId };
  },
  async sendEmail(to, subject, text, idempotencyKey, html) {
    return sendEmail(await getEmailConfig(), { to, subject, text, idempotencyKey, ...(html ? { html } : {}) }, emailDeps());
  },
};

// v1.54.14: the message id and, for SMTP, the relay's queue id ("id=…"), so GoDaddy can trace it.
export function deliveryReference(sent: { id: string | null; receipt?: string }): string | null {
  const queueId = sent.receipt ? queueIdFrom(sent.receipt) : null;
  const reference = [queueId ? `queue ${queueId}` : null, sent.id].filter(Boolean).join(" | ");
  return reference ? reference.slice(0, 255) : null;
}

function failureCode(error: unknown): string {
  if (error instanceof CeoitboxError || error instanceof EmailSendError) return error.code;
  return "UNEXPECTED_ERROR";
}

// D-243: when the first failed send is tried again, in seconds; null = never
// (not retryable, or the retry limit is 0). The first retry is retry 1 of the
// limit, and a provider's Retry-After is respected.
async function firstRetrySeconds(deps: NotifyDeps, code: string, error: unknown): Promise<number | null> {
  if (!isRetryableCode(code)) return null;
  const limit = deps.retryLimit ? await deps.retryLimit().catch(() => DEFAULT_RETRY_LIMIT) : DEFAULT_RETRY_LIMIT;
  const minutes = retryDelayMinutes(code, error, 1, limit);
  return minutes === null ? null : minutes * 60;
}

export type ChannelOutcome = { status: "SENT" | "FAILED" | "SKIPPED"; code?: string } | null;

// What happened, for callers that show it (e.g. "link emailed"). Never
// thrown: notify() still can't fail the business action.
export interface NotifySummary {
  recorded: boolean;
  notificationId?: number; // v1.110.0: the in-app row (when recorded)
  inactive?: boolean; // nobody to tell (no such active person): nothing to retry
  email: ChannelOutcome;
  whatsapp: ChannelOutcome;
  push?: { status: "QUEUED" | "SKIPPED"; code?: string; devices: number } | null; // D-252
}

export async function notifyWithDeps(raw: NotifyInput, deps: NotifyDeps, options: NotifyOptions = {}): Promise<NotifySummary> {
  const input = plainNotifyInput(raw);
  const summary: NotifySummary = { recorded: false, email: null, whatsapp: null };
  let notificationId: number;
  let recipient: NotificationRecipient | null;
  try {
    recipient = await deps.findRecipient(input.userId);
    if (!recipient || !recipient.active) return { ...summary, inactive: true };
    notificationId = await deps.createNotification({
      eventType: input.eventType,
      userId: input.userId,
      title: input.title,
      message: input.message,
      deepLink: input.deepLink ?? null,
      entity: input.entity ?? null,
      priority: input.priority,
      broadcastId: input.broadcastId ?? null,
    });
    summary.recorded = true;
    summary.notificationId = notificationId;
  } catch (error) {
    logError("notify: could not record notification", error, { eventType: input.eventType, userId: input.userId });
    return summary;
  }

  // #6: email / WhatsApp the person switched off for this kind of message.
  // Mandatory kinds always go (preferences.ts). The inbox row above is kept.
  const optOuts = deps.loadOptOuts ? await deps.loadOptOuts(input.userId).catch(() => new Set<string>()) : new Set<string>();
  // D-231: the app alert switched off: the message stays in Notifications, read.
  if ((input.inAppRead || !channelWanted(input.eventType, "INAPP", optOuts)) && deps.markRead) await deps.markRead(notificationId).catch(() => undefined);
  // D-231: Do not disturb holds email and WhatsApp (not security messages).
  const dnd = deps.loadDnd ? await deps.loadDnd(input.userId).catch(() => NO_DND) : NO_DND;
  const quiet = dndApplies(input.eventType) && dndHolds(dnd, deps.now ? deps.now() : new Date());
  const skip = (wanted: boolean) => (!wanted ? "USER_PREFERENCE" : quiet ? "DO_NOT_DISTURB" : null);
  const emailSkip = skip(channelWanted(input.eventType, "EMAIL", optOuts));
  const whatsappSkip = skip(channelWanted(input.eventType, "WHATSAPP", optOuts));
  const emailWanted = emailSkip === null;
  const whatsappWanted = whatsappSkip === null;
  if (input.email && emailSkip) {
    summary.email = { status: "SKIPPED", code: emailSkip };
    await safeDelivery(deps, { notificationId, channel: "EMAIL", provider: "RESEND", status: "SKIPPED", failureCode: emailSkip });
  }
  const direct = input.whatsappMessage ?? null;
  const wantsWhatsApp = Boolean(input.whatsappVariables || direct);
  if (wantsWhatsApp && whatsappSkip) {
    summary.whatsapp = { status: "SKIPPED", code: whatsappSkip };
    await safeDelivery(deps, { notificationId, channel: "WHATSAPP", provider: "CEOITBOX", status: "SKIPPED", failureCode: whatsappSkip });
  }

  // D-252: phone and desktop notifications. Queued per device and sent in the
  // background; they never wait for (or depend on) the person's session.
  if (deps.queuePush) {
    const pushSkip = skip(channelWanted(input.eventType, "PUSH", optOuts));
    summary.push = await deps
      .queuePush({ notificationId, userId: input.userId, eventType: input.eventType, title: input.title, message: input.message, deepLink: input.deepLink ?? null, entity: input.entity ?? null, priority: input.priority, skipCode: pushSkip })
      .catch((error) => {
        logError("notify: push queue failed", error, { eventType: input.eventType, userId: input.userId });
        return null;
      });
  }

  const reference = options.reference ?? `ars-n${notificationId}`;

  if (input.email && emailWanted) {
    // Sending and recording fail separately: a send that worked must never
    // be marked FAILED and retried (that would send it twice).
    let sent: { id: string | null; provider?: EmailProvider; receipt?: string } | null = null;
    // D-243: kept with the delivery, so the retry runner sends with the same key.
    const idempotencyKey = `${reference}-email`;
    try {
      sent = input.email.html ? await deps.sendEmail(recipient.email, input.email.subject, input.email.text, idempotencyKey, input.email.html) : await deps.sendEmail(recipient.email, input.email.subject, input.email.text, idempotencyKey);
    } catch (error) {
      const code = failureCode(error);
      logError("notify: email failed", error, { eventType: input.eventType, userId: input.userId });
      summary.email = { status: "FAILED", code };
      await safeDelivery(deps, {
        notificationId,
        channel: "EMAIL",
        provider: failedProvider(error, null),
        status: "FAILED",
        failureCode: code,
        payload: { to: recipient.email, subject: input.email.subject, text: input.email.text, idempotencyKey, ...(input.email.html ? { html: input.email.html } : {}) },
        retryInSeconds: await firstRetrySeconds(deps, code, error),
      });
    }
    if (sent) {
      summary.email = { status: "SENT" };
      await safeDelivery(deps, { notificationId, channel: "EMAIL", provider: sent.provider ?? "RESEND", status: "SENT", providerReference: deliveryReference(sent) });
    }
  }

  if (wantsWhatsApp && whatsappWanted) {
    if (!recipient.whatsappNumber) {
      summary.whatsapp = { status: "SKIPPED", code: "NO_WHATSAPP_NUMBER" };
      await safeDelivery(deps, { notificationId, channel: "WHATSAPP", provider: "CEOITBOX", status: "SKIPPED", failureCode: "NO_WHATSAPP_NUMBER" });
    } else if (direct) {
      // v1.110.0 (D-643): the caller's template, header document and button.
      let sent: { waMessageId: string } | null = null;
      try {
        if (!deps.sendWhatsAppDirect) throw new Error("TEMPLATE_NOT_CONFIGURED");
        sent = await deps.sendWhatsAppDirect(recipient.whatsappNumber, direct, reference);
      } catch (error) {
        const code = error instanceof Error && error.message === "TEMPLATE_NOT_CONFIGURED" ? "TEMPLATE_NOT_CONFIGURED" : failureCode(error);
        logError("notify: WhatsApp failed", error, { eventType: input.eventType, userId: input.userId });
        summary.whatsapp = { status: "FAILED", code };
        await safeDelivery(deps, {
          notificationId,
          channel: "WHATSAPP",
          provider: "CEOITBOX",
          status: "FAILED",
          failureCode: code,
          // The retry runner sends the same message again (same reference = same userMessageId).
          payload: { to: recipient.whatsappNumber, direct, reference },
          retryInSeconds: await firstRetrySeconds(deps, code, error),
        });
      }
      if (sent) {
        summary.whatsapp = { status: "SENT" };
        await safeDelivery(deps, { notificationId, channel: "WHATSAPP", provider: "CEOITBOX", status: "SENT", providerReference: sent.waMessageId });
      }
    } else if (input.whatsappVariables) {
      let template: ActiveTemplate | null = null;
      try {
        template = await deps.findActiveTemplate(input.eventType);
      } catch (error) {
        logError("notify: template lookup failed", error, { eventType: input.eventType });
      }
      if (!template) {
        // Templates for this event are not supplied/approved yet (Q-013).
        summary.whatsapp = { status: "SKIPPED", code: "TEMPLATE_NOT_CONFIGURED" };
        await safeDelivery(deps, { notificationId, channel: "WHATSAPP", provider: "CEOITBOX", status: "SKIPPED", failureCode: "TEMPLATE_NOT_CONFIGURED" });
      } else {
        const values = input.whatsappVariables;
        const variables = template.variableKeys.map((key) => whatsappValue(values[key] ?? ""));
        let sent: { waMessageId: string } | null = null;
        try {
          // Our reference shows in CEOITBox reports (userMessageId).
          sent = await deps.sendWhatsApp(recipient.whatsappNumber, template, variables, reference);
        } catch (error) {
          const code = failureCode(error);
          logError("notify: WhatsApp failed", error, { eventType: input.eventType, userId: input.userId });
          summary.whatsapp = { status: "FAILED", code };
          await safeDelivery(deps, {
            notificationId,
            channel: "WHATSAPP",
            provider: "CEOITBOX",
            status: "FAILED",
            failureCode: code,
            // D-243: the reference is kept, so a retry carries the same userMessageId.
            payload: { to: recipient.whatsappNumber, templateId: template.id, variables, reference },
            retryInSeconds: await firstRetrySeconds(deps, code, error),
          });
        }
        if (sent) {
          summary.whatsapp = { status: "SENT" };
          await safeDelivery(deps, { notificationId, channel: "WHATSAPP", provider: "CEOITBOX", status: "SENT", providerReference: sent.waMessageId });
        }
      }
    }
  }
  return summary;
}

async function safeDelivery(deps: NotifyDeps, input: Parameters<NotifyDeps["createDelivery"]>[0]): Promise<void> {
  try {
    await deps.createDelivery(input);
  } catch (error) {
    logError("notify: could not record delivery", error, { channel: input.channel });
  }
}

export function notify(input: NotifyInput, options: NotifyOptions = {}): Promise<NotifySummary> {
  return notifyWithDeps(input, defaultDeps, options);
}
