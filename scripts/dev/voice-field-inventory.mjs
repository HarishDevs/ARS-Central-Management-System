// v1.129.0 (D-805): the voice dictation field inventory. Scans every page and
// component (app/, features/) for text fields and writes
// docs/voice-dictation/FIELD-INVENTORY.md: each eligible field, its module
// and the adapter that covers it, and every excluded field counted by reason.
// The same rules as features/voice/eligibility.ts, read from the source
// (a field whose type is decided at run time is listed as such; the browser
// applies the real rules when it gets focus). Run: node scripts/dev/voice-field-inventory.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const OUT = path.join(root, "docs", "voice-dictation", "FIELD-INVENTORY.md");

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith(".tsx")) out.push(full);
  }
  return out;
}

const MODULES = [
  [/^app\/\(public\)|^features\/(auth|public)\//, "Signed-out pages (sign-in, public)"],
  [/^app\/try\//, "Signed-out pages (sign-in, public)"],
  [/^features\/requests\/(DynamicFields|CustomApprovalForm)|^features\/work\/forms\/|^features\/admin\/FormFieldsEditor/, "Forms & form builder"],
  [/^features\/(requests|journey|collaborating)\/|^app\/users\/(requests|approvals|queue|custom|new|approved|approved-by-me|collaborating|delegation|search|records|drafts)/, "Approvals & requests"],
  [/^features\/comments\/|CommentThread|Discussion/, "Comments & discussion"],
  [/^features\/meetings\/|^app\/users\/meetings/, "Meetings"],
  [/^features\/tickets\/|^app\/users\/tickets/, "Tickets"],
  [/^features\/modules\/Info|^app\/users\/information/, "Information & announcements"],
  [/^features\/(work|modules)\/|^app\/users\/(work|tasks)/, "Tasks & projects (PM)"],
  [/^features\/ai\/|^app\/users\/ai/, "AI / Pico Bot"],
  [/^features\/calendar\/|^app\/users\/calendar/, "Calendar"],
  [/^features\/(dealer360)\/|^app\/users\/dealer-360/, "Dealer 360"],
  [/^features\/(analytics|reports)\/|^app\/users\/(analytics|reports)/, "Analytics & reports"],
  [/^features\/superadmin\/|^app\/superadmin/, "Super Admin"],
  [/^features\/admin\/|^app\/admin/, "Admin"],
  [/^features\/(home|help|mobile|pwa|integrations)\/|^app\/users\/(help|home|menu|more|profile|security|notifications|inbox|people|overdue)/, "Home, help, profile & notifications"],
  [/^features\/shell\//, "App shell (search, menus, profile)"],
  [/^features\/ui\//, "Shared components"],
];
const moduleOf = (file) => (MODULES.find(([pattern]) => pattern.test(file)) ?? [null, "Other"])[1];

// The JSX element starting at `start`: up to its closing ">" outside braces and strings.
function elementText(source, start) {
  let depth = 0;
  let quote = null;
  for (let index = start; index < source.length; index += 1) {
    const char = source[index];
    if (quote) {
      if (char === quote && source[index - 1] !== "\\") quote = null;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") quote = char;
    else if (char === "{") depth += 1;
    else if (char === "}") depth -= 1;
    else if (char === ">" && depth === 0) return source.slice(start, index + 1);
  }
  return source.slice(start, start + 400);
}
const attr = (text, name) => {
  const match = text.match(new RegExp(`\\s${name}=(?:"([^"]*)"|'([^']*)'|\\{"([^"]*)"\\}|(\\{))`));
  if (!match) return undefined;
  if (match[4]) return "{dynamic}";
  return match[1] ?? match[2] ?? match[3];
};
const has = (text, name) => new RegExp(`\\s${name}(\\s|=|/?>)`).test(text);

const SECRET = /(password|passcode|passwd|passphrase|one[-_]?time|secret|token|api[-_]?key|captcha|(^|[^a-z])(pwd|otp|pin|cvv|cvc|mfa|2fa)([^a-z]|$))/i;
const TEXT_TYPES = new Set(["", "text", "search"]);

function classify(kind, text, file, module) {
  if (module.startsWith("Signed-out")) return { excluded: "signed-out page (no microphone: dictation is for signed-in pages)" };
  if (/data-voice="off"/.test(text)) return { excluded: 'opted out (data-voice="off")' };
  if (/aria-hidden="true"|aria-hidden=\{true\}/.test(text)) return { excluded: "hidden helper box (aria-hidden)" };
  if (kind === "RichEditor") return { adapter: "Rich text (TipTap editor commands)" };
  if (kind === "contentEditable") return { adapter: "contenteditable" };
  const name = attr(text, "name") ?? "";
  const id = attr(text, "id") ?? "";
  if (SECRET.test(name) || SECRET.test(id) || /one-time-code|current-password|new-password/.test(attr(text, "autoComplete") ?? "")) return { excluded: "password / code / secret" };
  if (has(text, "readOnly") && !/readOnly=\{false\}/.test(text)) return { excluded: "read-only" };
  if (kind === "textarea") return { adapter: "Textarea (native value + input event; undo via insertText)" };
  const type = (attr(text, "type") ?? "text").toLowerCase();
  const mode = (attr(text, "inputMode") ?? "").toLowerCase();
  if (["numeric", "decimal", "tel", "email", "url"].includes(mode)) return { excluded: `numeric / structured (inputMode ${mode})` };
  if (type === "{dynamic}") return { adapter: "Input (type decided at run time: text types get the microphone, others don't)", dynamic: true };
  if (type === "hidden") return { excluded: "hidden" };
  if (type === "password") return { excluded: "password / code / secret" };
  if (type === "file") return { excluded: "file" };
  if (["checkbox", "radio"].includes(type)) return { excluded: "checkbox / radio" };
  if (["date", "datetime-local", "time", "month", "week"].includes(type)) return { excluded: "date / time picker" };
  if (["number", "range"].includes(type)) return { excluded: "number / range" };
  if (["email", "tel", "url", "color"].includes(type)) return { excluded: `structured (${type})` };
  if (["submit", "button", "reset", "image"].includes(type)) return { excluded: "button" };
  if (!TEXT_TYPES.has(type)) return { excluded: `other (${type})` };
  const max = Number(attr(text, "maxLength"));
  if (Number.isFinite(max) && max < 8) return { excluded: "short code box (maxLength under 8)" };
  return { adapter: type === "search" ? "Input (search box)" : "Input (native value + input event; undo via insertText)" };
}

function describe(text) {
  const label = attr(text, "aria-label") ?? attr(text, "label") ?? attr(text, "placeholder") ?? attr(text, "name") ?? attr(text, "id") ?? "";
  return label === "{dynamic}" ? "(label set at run time)" : label.replace(/\|/g, "/").slice(0, 70);
}

const files = [...walk(path.join(root, "app")), ...walk(path.join(root, "features"))].map((full) => path.relative(root, full).replace(/\\/g, "/")).sort();
const rows = [];
for (const file of files) {
  if (file.startsWith("features/voice/")) continue;
  const source = fs.readFileSync(path.join(root, file), "utf8");
  const pattern = /<(input|textarea|RichEditor)\b|\bcontentEditable\b/g;
  let match;
  while ((match = pattern.exec(source))) {
    const kind = match[1] ?? "contentEditable";
    if (file === "features/ui/RichEditor.tsx" && kind === "input") continue; // the editor's own hidden value
    if (file === "features/ui/rich/TipTapEditor.tsx") continue; // the editor itself (covered as RichEditor where used)
    const text = kind === "contentEditable" ? source.slice(Math.max(0, source.lastIndexOf("<", match.index)), match.index + 200) : elementText(source, match.index);
    const line = source.slice(0, match.index).split("\n").length;
    const area = moduleOf(file);
    rows.push({ file, line, kind, module: area, label: describe(text), ...classify(kind, text, file, area) });
  }
}

const eligible = rows.filter((row) => row.adapter);
const excluded = rows.filter((row) => row.excluded);
const byModule = new Map();
for (const row of rows) {
  const entry = byModule.get(row.module) ?? { input: 0, textarea: 0, rich: 0, editable: 0, excluded: 0 };
  if (row.excluded) entry.excluded += 1;
  else if (row.kind === "RichEditor") entry.rich += 1;
  else if (row.kind === "contentEditable") entry.editable += 1;
  else if (row.kind === "textarea") entry.textarea += 1;
  else entry.input += 1;
  byModule.set(row.module, entry);
}
const reasons = new Map();
for (const row of excluded) reasons.set(row.excluded, (reasons.get(row.excluded) ?? 0) + 1);

const lines = [];
lines.push("# Voice dictation: field inventory (v1.129.0)");
lines.push("");
lines.push("Generated by `node scripts/dev/voice-field-inventory.mjs` from the source (app/, features/). Re-run it after adding fields; future modules inherit dictation through the same global layer, so a new text field needs no change of its own.");
lines.push("");
lines.push("**How every field is covered.** There is no per-field wiring: `VoiceDictationProvider` (mounted once in `AppShell`, so on every signed-in page of Users, Admin and Super Admin) watches which field has focus and applies `features/voice/eligibility.ts`. An eligible field shows the microphone; its adapter (`features/voice/adapters.ts`, `features/voice/tiptap-target.ts`) inserts the words. Form-builder fields are rendered by `features/requests/DynamicFields.tsx` (request forms, ticket forms, information and task types) and `features/work/forms/FillForm.tsx` (project intake forms): their text fields are inputs, their long-text fields the rich text editor, and their number / currency / date / choice / person / file fields are excluded by the same rules.");
lines.push("");
lines.push(`**Totals:** ${rows.length} field elements in ${new Set(rows.map((row) => row.file)).size} files; **${eligible.length} eligible** (${eligible.filter((row) => row.kind === "input").length} inputs, ${eligible.filter((row) => row.kind === "textarea").length} textareas, ${eligible.filter((row) => row.kind === "RichEditor").length} rich text editors, ${eligible.filter((row) => row.kind === "contentEditable").length} contenteditable), **${excluded.length} excluded**.`);
lines.push("");
lines.push("## By module");
lines.push("");
lines.push("| Module | Inputs | Textareas | Rich text | Contenteditable | Excluded |");
lines.push("|---|---:|---:|---:|---:|---:|");
for (const [module, entry] of [...byModule.entries()].sort((a, b) => a[0].localeCompare(b[0]))) lines.push(`| ${module} | ${entry.input} | ${entry.textarea} | ${entry.rich} | ${entry.editable} | ${entry.excluded} |`);
lines.push("");
lines.push("Modules not in the list (LMS, employee areas) don't exist in ARS-CMS yet; IT Assets (v1.128.0, in a parallel build) and any later module inherit dictation through the shared layer when they land.");
lines.push("");
lines.push("## Excluded, by reason");
lines.push("");
lines.push("| Reason | Fields |");
lines.push("|---|---:|");
for (const [reason, count] of [...reasons.entries()].sort((a, b) => b[1] - a[1])) lines.push(`| ${reason} | ${count} |`);
lines.push("");
lines.push("Also excluded at run time (not visible in the source): disabled and read-only fields, fields inside `[aria-hidden=\"true\"]` or `[inert]`, `role=\"spinbutton\"`, digits-only `pattern`, and Admin's central list (Admin → Set-up → Voice dictation → Fields without a microphone).");
lines.push("");
lines.push("## Every eligible field");
lines.push("");
let heading = "";
for (const row of [...eligible].sort((a, b) => a.module.localeCompare(b.module) || a.file.localeCompare(b.file) || a.line - b.line)) {
  if (row.module !== heading) {
    heading = row.module;
    lines.push("");
    lines.push(`### ${heading}`);
    lines.push("");
    lines.push("| File | Line | Field | Adapter |");
    lines.push("|---|---:|---|---|");
  }
  lines.push(`| \`${row.file}\` | ${row.line} | ${row.label || "—"} | ${row.adapter} |`);
}
lines.push("");
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, lines.join("\n"));
console.log(`voice field inventory: ${rows.length} fields, ${eligible.length} eligible, ${excluded.length} excluded -> ${path.relative(root, OUT)}`);
