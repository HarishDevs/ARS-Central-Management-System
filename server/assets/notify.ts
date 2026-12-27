import "server-only";
import { insertOutbox } from "@/lib/db/repositories/outbox.repository";
import { afterResponse } from "@/lib/http/after-response";
import { appBaseUrl } from "@/lib/http/app-url";
import type { Queryable } from "@/lib/db/client";
import type { NotifyInput } from "@/server/notifications/notify";

// v1.128.0 (D-787): IT Assets messages reuse the notification outbox: written
// in the business transaction, delivered after the commit (in-app + email;
// the outbox's claim, retry and logs apply). No WhatsApp template was
// supplied for assets, so WhatsApp is not used (Q-062).

export interface AssetMessage {
  eventType: "ASSET_HANDOVER" | "ASSET_ACKNOWLEDGED" | "ASSET_TRANSFER" | "ASSET_RETURNED" | "ASSET_REPAIR" | "ASSET_AUDIT" | "ASSET_REMINDER" | "ASSET_APPROVAL_OUTCOME" | "ASSET_EXIT_CLEARANCE";
  userId: number;
  title: string;
  message: string;
  path: string; // an in-app /users/... path
}

export function toNotify(message: AssetMessage): NotifyInput {
  const link = `${appBaseUrl()}${message.path}`;
  return {
    eventType: message.eventType,
    userId: message.userId,
    title: message.title.slice(0, 200),
    message: message.message.slice(0, 1000),
    deepLink: message.path,
    entity: null,
    email: { subject: `ARS-CMS IT Assets: ${message.title}`.slice(0, 200), text: `${message.message}\n\nOpen: ${link}\n\nThis is an automated message from ARS-CMS.` },
    whatsappVariables: null,
  };
}

export async function queueAssetMessages(messages: readonly AssetMessage[], db: Queryable): Promise<number[]> {
  if (!messages.length) return [];
  return insertOutbox(null, messages.map(toNotify), db);
}

export async function sendQueued(ids: readonly number[]): Promise<void> {
  if (!ids.length) return;
  await afterResponse("IT Assets messages", async () => {
    const { deliverOutbox } = await import("@/server/approvals/service");
    await deliverOutbox(ids);
  });
}
