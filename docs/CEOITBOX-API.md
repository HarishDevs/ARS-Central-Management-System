# CEOITBox API: what the app uses

This is a summary of the owner's master documents for API services (D-076):
- `CEOITBOX_API_Master_Documentation.docx` (the full field-by-field reference);
- `CEOITBOX_API_Integration_Guide.docx`.

Both are dated 8 October 2026 and kept outside the repository. No key, Phone ID secret or password belongs in this file or anywhere in the code.

## Connection
| Item | Where it lives in the app |
|---|---|
| Base URL `https://official.ceoitbox.com` | /superadmin/connections/whatsapp (`whatsapp.ceoitbox_base_url`) |
| API key, sent as the `x-api-key` header | /superadmin/connections/whatsapp, stored encrypted (`whatsapp.ceoitbox_api_key`). Never an env var, never in logs, never shown again after saving |
| Phone ID, sent as `x-phone-id` | Optional while the account has one number (as of 8 Oct 2026). Set it if more numbers are connected |

Use a **separate API key for this app**, named for example "ARS Approvals – prod". Don't reuse the Power BI, Salesforce or Google Sheet keys. Rotate it every 90 days: create a new key, paste it in /superadmin, send a test, switch the old key off, then delete it.

## Endpoints the app calls (`server/integrations/ceoitbox/client.ts`)
| What | Call | Used by |
|---|---|---|
| Send a template message | `POST /api/v1/whatsapp/sendMessage` with `{to, templateName, language, templateVariables[], userMessageId}` | Every notification (`userMessageId` = `ars-n<notification id>`), sign-in codes, test sends |
| Create a template for Meta to approve | `POST /api/v1/messageTemplate/create` with `{name, language, category, components[]}`. BODY carries `{{1}}`… and `example.body_text`; FOOTER is optional | /superadmin/connections/whatsapp/templates → Submit |
| Pull the latest status from Meta | `GET /api/v1/whatsapp/syncTemplatesFromMeta` (empty 200) | /superadmin/connections/whatsapp/templates → Sync status |
| List templates and their status | `POST /api/v1/messageTemplate/getTemplates` with `{pagination{current,pageSize}, order[], search[]}`. Each result's `template` holds Meta's `name, language, category, status, rejected_reason` | Sync status |

### A template with a PDF header and a link button (v1.110.0, D-643; confirmed v1.110.2, D-647)
The daily overdue report on WhatsApp uses two approved templates with a **DOCUMENT header** (the PDF) and a **dynamic URL button** (base `https://approval.arssteels.net/{{1}}`). CEOITBox's `TemplateMessage` schema (shown by the owner on 4 Dec 2026): `templateName`*, `language`*, `to`*, `templateVariables` (a list of strings, "Variables to replace in template"), `metaMediaId`, `fileUrl` (one string, "URL of media file for templates with media"), `base64File`, `ftpFilePath`, `location`, `flow`, `files` (carousel templates only), `orderDetail`. There is no button or file-name field. The request is built in one function, `templateMessagePayload` in `server/integrations/ceoitbox/client.ts`, in one of three shapes chosen by the setting `whatsapp.ceoitbox_media_shape` (Connections → WhatsApp):

| Shape | Extra fields sent with `{templateName, language, to, templateVariables, userMessageId}` |
|---|---|
| `CEOITBOX` (default, v1.110.2) | `fileUrl: "<link>"`; the button's value appended to `templateVariables` after the body values, e.g. `["Asha", "4 Dec 2026", "3", "5", "users/overdue"]` |
| `FLAT` (fallback) | `headerDocument: {link, filename}`, `buttonVariables: ["users/overdue"]` |
| `META` (fallback) | `components: [{type: "header", parameters: [{type: "document", document: {link, filename}}]}, {type: "button", sub_type: "url", index: "0", parameters: [{type: "text", text: "users/overdue"}]}]` (Meta Cloud API) |

`link` is `https://approval.arssteels.net/api/overdue-file/<43-character token>/<file name>.pdf` (public for 48 hours; the name at the end is what WhatsApp shows, since `fileUrl` has no file-name field). Check with Super Admin → Security → General → **WhatsApp it to me**. Not yet confirmed by a live send: that CEOITBox fills a dynamic URL button from the value after the body values; if the button is missing, try FLAT or META and tell IT what CEOITBox answered.

## How replies are handled
| Reply | Meaning | App behaviour |
|---|---|---|
| 200 `{id, waMessageId}` | Sent | Delivery recorded as SENT |
| 200 with an `error` object | Blocked before Meta: wallet too low, or the number opted out | `CEOITBOX_BLOCKED`. Not retried; shown in Message deliveries |
| 401 | Key wrong, switched off or deleted | `CEOITBOX_UNAUTHORIZED`. Not retried; fix the key |
| 400 (problem+json) | Meta refused: bad number, wrong template name or language, not approved, wrong variable count | `CEOITBOX_REJECTED`, with Meta's detail. Not retried |
| 5xx, network, timeout | Temporary | Retried with back-off (retry runner, `whatsapp.retry_limit`) |

## Template rules the creator enforces
- Category **Utility** for notifications. Language `en`.
- Names use lowercase letters, numbers and `_`.
- A message can't start or end with a placeholder, and two placeholders can't sit side by side.
- Every placeholder needs a sample.
- At most 1,024 characters. The footer has at most 60 characters and no placeholders.
- Values are sent on one line, cut to 300 characters, and never empty.
- An approved or pending name can't be reused for new wording, so a change becomes `_v2`, `_v3`…
- Meta's statuses:
  - APPROVED: live;
  - PENDING or IN_APPEAL: waiting;
  - REJECTED: shown with the reason;
  - PAUSED or DISABLED: stops sending.

## Not used yet (available when needed)
- Webhooks for delivery and read receipts. They need an HTTPS endpoint that checks a secret header.
- Delivery report by `userMessageId`.
- Media upload (v1.110.0 sends the PDF by link instead, above).
- Bulk campaigns.
- Contacts.
- Agents.
- Chat assignment.
