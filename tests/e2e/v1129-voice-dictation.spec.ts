import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import type { RowDataPacket } from "mysql2/promise";
import { db, fillDue, sessionCookie, userIdByLogin } from "./db";

// v1.129.0 (owner's spec, 27 Dec 2026; D-800..D-810): Global Voice
// Dictation with a mocked SpeechRecognition (real microphones can't be
// automated: docs/voice-dictation/REAL-DEVICE-CHECKLIST.md). Every case in the
// spec's Tests list. Self-sufficient (CI shards run on fresh databases): each
// test resets the voice settings and the person's own voice choices it uses,
// and creates its own calendar entry / task.
const tag = Date.now().toString(36).toUpperCase();
const SHOTS = process.env.E2E_SHOTS_DIR ?? null;

interface MockOptions {
  availability?: "available" | "downloadable" | "downloading" | "unavailable";
  installOk?: boolean;
  unsupported?: boolean;
  deny?: boolean;
  languages?: string[];
}

// The browser's SpeechRecognition, replaced before the app loads. Tests drive it with window.__voice.
function installMock(options: MockOptions) {
  const scope = window as unknown as Record<string, unknown>;
  if (options.languages) Object.defineProperty(navigator, "languages", { get: () => options.languages, configurable: true });
  if (options.unsupported) {
    delete scope.SpeechRecognition;
    delete scope.webkitSpeechRecognition;
    return;
  }
  type Handler = ((event?: unknown) => void) | null;
  const control = { instances: [] as MockRecognition[], availability: options.availability ?? "unavailable", installOk: options.installOk ?? true, deny: Boolean(options.deny), log: [] as string[] };
  class MockRecognition {
    lang = "";
    continuous = false;
    interimResults = false;
    maxAlternatives = 1;
    aborted = false;
    stopped = false;
    private local = false;
    onstart: Handler = null;
    onaudiostart: Handler = null;
    onresult: Handler = null;
    onerror: Handler = null;
    onend: Handler = null;
    get processLocally() {
      return this.local;
    }
    set processLocally(value: boolean) {
      this.local = value;
    }
    constructor() {
      control.instances.push(this);
    }
    start() {
      control.log.push(`start:${this.lang}:${this.local ? "local" : "service"}`);
      setTimeout(() => {
        if (this.aborted) return;
        if (control.deny) {
          this.onerror?.({ error: "not-allowed" });
          this.onend?.();
          return;
        }
        this.onstart?.();
        this.onaudiostart?.();
      }, 30);
    }
    stop() {
      this.stopped = true;
      control.log.push("stop");
      setTimeout(() => this.onend?.(), 20);
    }
    abort() {
      this.aborted = true;
      control.log.push("abort");
      setTimeout(() => this.onend?.(), 0);
    }
    static async available() {
      return control.availability;
    }
    static async install() {
      control.log.push("install");
      if (control.installOk) control.availability = "available";
      return control.installOk;
    }
  }
  scope.SpeechRecognition = MockRecognition;
  scope.webkitSpeechRecognition = MockRecognition;
  scope.__voice = {
    control,
    say(list: [string, boolean][], index = 0) {
      const recognition = control.instances[control.instances.length - 1];
      const results = list.map(([transcript, isFinal]) => Object.assign([{ transcript, confidence: 0.9 }], { isFinal }));
      recognition?.onresult?.({ resultIndex: index, results });
    },
    error(code: string) {
      const recognition = control.instances[control.instances.length - 1];
      recognition?.onerror?.({ error: code });
      recognition?.onend?.();
    },
    end() {
      control.instances[control.instances.length - 1]?.onend?.();
    },
  };
}

type VoiceWindow = { __voice: { control: { log: string[]; instances: { aborted: boolean; lang: string }[] }; say: (list: [string, boolean][], index?: number) => void; error: (code: string) => void; end: () => void } };
const say = (page: Page, list: [string, boolean][], index = 0) => page.evaluate(([items, at]) => (window as unknown as VoiceWindow).__voice.say(items as [string, boolean][], at as number), [list, index] as const);
const voiceError = (page: Page, code: string) => page.evaluate((value) => (window as unknown as VoiceWindow).__voice.error(value), code);
const voiceLog = (page: Page) => page.evaluate(() => (window as unknown as VoiceWindow).__voice.control.log);

async function as(context: BrowserContext, loginId: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId)]);
}
async function setting(key: string, value: string | null) {
  const conn = await db();
  try {
    if (value === null) await conn.query("DELETE FROM system_settings WHERE setting_key = ?", [key]);
    else await conn.query("INSERT INTO system_settings (setting_key, setting_group, value_type, encrypted, value) VALUES (?, 'VOICE', 'STRING', FALSE, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)", [key, value]);
  } finally {
    await conn.end();
  }
}
async function resetVoice(loginId: string, prefs: { noticeSeen?: boolean; language?: string } = {}) {
  const conn = await db();
  try {
    await conn.query("DELETE FROM system_settings WHERE setting_key IN ('voice.enabled', 'voice.privacy_mode', 'voice.excluded_fields')");
    const id = await userIdByLogin(loginId);
    await conn.query("DELETE FROM user_settings WHERE user_id = ? AND setting_key LIKE 'voice.%'", [id]);
    if (prefs.noticeSeen) await conn.query("INSERT INTO user_settings (user_id, setting_key, value) VALUES (?, 'voice.notice_seen', 'e2e')", [id]);
    if (prefs.language) await conn.query("INSERT INTO user_settings (user_id, setting_key, value) VALUES (?, 'voice.language', ?)", [id, prefs.language]);
  } finally {
    await conn.end();
  }
}
async function userSetting(loginId: string, key: string): Promise<string | null> {
  const conn = await db();
  try {
    const [rows] = await conn.query<RowDataPacket[]>("SELECT value FROM user_settings WHERE user_id = ? AND setting_key = ?", [await userIdByLogin(loginId), key]);
    return rows[0] ? String(rows[0].value) : null;
  } finally {
    await conn.end();
  }
}
async function axe(page: Page) {
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  return result.violations.filter((violation) => violation.impact === "serious" || violation.impact === "critical").map((violation) => `${violation.id}: ${violation.nodes.slice(0, 3).map((node) => node.target.join(" ")).join(" | ")}`);
}
async function shot(page: Page, part: Locator | Page, name: string) {
  if (!SHOTS) return;
  await part.screenshot({ path: `${SHOTS}/${name}-light.png` });
  await page.emulateMedia({ colorScheme: "dark" });
  await part.screenshot({ path: `${SHOTS}/${name}-dark.png` });
  await page.emulateMedia({ colorScheme: "light" });
}
async function phoneShot(page: Page, name: string, focus?: () => Promise<void>) {
  if (!SHOTS) return;
  const size = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  if (focus) await focus();
  await page.screenshot({ path: `${SHOTS}/${name}-phone.png` });
  if (size) await page.setViewportSize(size);
}

const mic = (page: Page) => page.getByTestId("voice-mic");
const panel = (page: Page) => page.getByTestId("voice-panel");
const status = (page: Page) => page.getByTestId("voice-status");

async function openCalendarEntry(page: Page) {
  await page.goto("/users/calendar");
  await page.getByText("Add a personal entry").click();
  const form = page.getByRole("form", { name: "New entry" });
  return { title: form.getByLabel("Title"), notes: form.getByLabel("Notes (optional)"), form };
}
async function openCreateTask(page: Page) {
  await page.goto("/users/work/my-tasks?create=task");
  const dialog = page.getByTestId("create-dialog");
  await expect(dialog).toBeVisible();
  return { dialog, title: dialog.locator("#create-title"), description: dialog.getByRole("textbox", { name: "Description" }) };
}
// Starts listening in the focused field (notice already seen).
async function startListening(page: Page, field: Locator) {
  await field.click();
  await mic(page).click();
  await expect(status(page)).toHaveText(/^Listening/);
}

test.afterAll(async () => {
  await resetVoice("E2E_STAFF");
  await resetVoice("E2E_ADMIN");
});

test("headers allow the microphone on ARS-CMS's own pages only", async ({ request }) => {
  const response = await request.get("/login");
  expect(response.headers()["permissions-policy"]).toBe("camera=(self), microphone=(self), geolocation=()");
});

test("support detection: an unsupported browser says so and typing still works", async ({ page, context }) => {
  await resetVoice("E2E_STAFF", { noticeSeen: true });
  await as(context, "E2E_STAFF");
  await page.addInitScript(installMock, { unsupported: true });
  const { title } = await openCalendarEntry(page);
  await title.click();
  await expect(mic(page)).toHaveAttribute("data-state", "unsupported");
  await mic(page).click();
  await expect(status(page)).toHaveText("Not supported in this browser");
  await expect(panel(page)).toContainText("Chrome or Edge");
  await title.pressSequentially("typed by hand");
  await expect(title).toHaveValue("typed by hand");
});

test("first use: the privacy notice, then listening with duration and language; interim shown, finals inserted once", async ({ page, context }) => {
  await resetVoice("E2E_STAFF");
  await as(context, "E2E_STAFF");
  await page.addInitScript(installMock, { languages: ["en-IN", "en"] });
  const { title } = await openCalendarEntry(page);
  await title.click();
  await expect(mic(page)).toBeVisible();
  await expect(mic(page)).toHaveAttribute("aria-pressed", "false");
  // The microphone sits inside the field and doesn't change its size or name.
  const before = await title.boundingBox();
  const spot = await mic(page).boundingBox();
  expect(spot!.x).toBeGreaterThan(before!.x);
  expect(spot!.x + spot!.width).toBeLessThanOrEqual(before!.x + before!.width);
  await expect(page.getByRole("textbox", { name: "Title" })).toHaveCount(1);
  await shot(page, page.getByRole("form", { name: "New entry" }), "1-mic-idle");
  await phoneShot(page, "1-mic-idle");
  await title.scrollIntoViewIfNeeded();

  await mic(page).click();
  await expect(page.getByTestId("voice-notice")).toContainText("Your speech is processed by your browser's speech service (Google/Microsoft); ARS-CMS doesn't store audio.");
  expect(await voiceLog(page)).toEqual([]); // nothing listens before Continue
  await shot(page, panel(page), "3-privacy-notice");
  await phoneShot(page, "3-privacy-notice");
  await title.scrollIntoViewIfNeeded();
  await page.getByTestId("voice-notice-continue").click();
  await expect(status(page)).toHaveText("Listening");
  await expect.poll(() => userSetting("E2E_STAFF", "voice.notice_seen")).not.toBeNull();
  expect(await voiceLog(page)).toEqual(["start:en-IN:service"]);
  await expect(mic(page)).toHaveAttribute("aria-pressed", "true");
  await expect(title).toBeFocused(); // focus never moved
  await expect(page.getByTestId("voice-language")).toHaveValue("auto");
  await expect(page.getByTestId("voice-language").locator("option:checked")).toHaveText("Automatic (English (India))");

  await say(page, [["team lunch", false]]);
  await expect(page.getByTestId("voice-interim")).toHaveText("team lunch");
  await expect(title).toHaveValue(""); // interim never inserted
  await say(page, [["team lunch with vendors", true]]);
  await say(page, [["team lunch with vendors", true]]); // the browser repeats the event
  await expect(title).toHaveValue("Team lunch with vendors");
  await expect(page.getByTestId("voice-duration")).toHaveText(/^0:0[1-9]$/, { timeout: 5000 });
  await shot(page, panel(page), "2-listening");
  await page.getByTestId("voice-stop").click();
  await expect(status(page)).toHaveText("Done: your words are in the field");
  await expect(mic(page)).toHaveAttribute("aria-pressed", "false");
  await expect(title).toHaveValue("Team lunch with vendors");
});

test("permission denied: says how to allow it and changes nothing", async ({ page, context }) => {
  await resetVoice("E2E_STAFF", { noticeSeen: true });
  await as(context, "E2E_STAFF");
  await page.addInitScript(installMock, { deny: true });
  const { title } = await openCalendarEntry(page);
  await title.fill("Keep this");
  await mic(page).click();
  await expect(status(page)).toHaveText("Microphone blocked");
  await expect(page.getByTestId("voice-detail")).toContainText("Allow the microphone for this site");
  await expect(mic(page)).toHaveAttribute("data-state", "denied");
  await expect(title).toHaveValue("Keep this");
  await shot(page, page.getByRole("form", { name: "New entry" }), "5-permission-denied");
  await phoneShot(page, "5-permission-denied");
});

test("cursor insertion keeps existing text; textarea and a second field; the form saves what was dictated", async ({ page, context }) => {
  await resetVoice("E2E_STAFF", { noticeSeen: true });
  await as(context, "E2E_STAFF");
  await page.addInitScript(installMock, {});
  const { title, notes, form } = await openCalendarEntry(page);
  await title.fill(`Review ${tag} today`);
  // Cursor after "Review": dictation goes there, the rest stays.
  await title.press("Home");
  for (let step = 0; step < "Review".length; step += 1) await title.press("ArrowRight");
  await mic(page).click();
  await expect(status(page)).toHaveText("Listening");
  await say(page, [["the budget", true]]);
  await expect(title).toHaveValue(`Review the budget ${tag} today`);
  await say(page, [["the budget", true], ["draft", true]], 1);
  await expect(title).toHaveValue(`Review the budget draft ${tag} today`);
  await page.getByTestId("voice-stop").click();

  // Multiple fields: the microphone follows focus; one microphone at a time.
  await notes.click();
  await expect(mic(page)).toHaveCount(1);
  const notesBox = await notes.boundingBox();
  const micBox = await mic(page).boundingBox();
  expect(micBox!.y).toBeGreaterThanOrEqual(notesBox!.y);
  await mic(page).click();
  await expect(status(page)).toHaveText("Listening");
  await say(page, [["bring the printouts.", true]]);
  await say(page, [["bring the printouts.", true], ["room two", true]], 1);
  await expect(notes).toHaveValue("Bring the printouts. Room two");
  await page.getByTestId("voice-stop").click();

  await form.getByRole("button", { name: "Add entry" }).click();
  await expect(page.getByText(`Review the budget draft ${tag} today`).first()).toBeVisible();
  const conn = await db();
  try {
    const [rows] = await conn.query<RowDataPacket[]>("SELECT notes FROM calendar_items WHERE title = ?", [`Review the budget draft ${tag} today`]);
    expect(rows[0]?.notes).toBe("Bring the printouts. Room two");
  } finally {
    await conn.end();
  }
});

test("rich text: the editor gets the words through its own commands (undo works) and the task saves them; a controlled title too", async ({ page, context }) => {
  await resetVoice("E2E_STAFF", { noticeSeen: true });
  await as(context, "E2E_STAFF");
  await page.addInitScript(installMock, {});
  const { dialog, title, description } = await openCreateTask(page);
  await startListening(page, title);
  await say(page, [[`site visit ${tag}`, true]]);
  await expect(title).toHaveValue(`Site visit ${tag}`);
  await page.getByTestId("voice-stop").click();

  await description.click();
  await expect(mic(page)).toBeVisible();
  await shot(page, dialog, "4-rich-text-mic");
  await mic(page).click();
  await expect(status(page)).toHaveText("Listening");
  await say(page, [["check the north gate", true]]);
  await expect(description).toHaveText("Check the north gate");
  await say(page, [["check the north gate", true], ["and the weighbridge.", true]], 1);
  await expect(description).toHaveText("Check the north gate and the weighbridge.");
  await shot(page, dialog, "4-rich-text-listening");
  await phoneShot(page, "4-rich-text-listening");
  await page.getByTestId("voice-stop").click();
  // One undo step per phrase (the editor's own history).
  await description.press("ControlOrMeta+z");
  await expect(description).toHaveText("Check the north gate");
  await description.press("ControlOrMeta+Shift+z");
  await expect(description).toHaveText("Check the north gate and the weighbridge.");

  await fillDue(dialog);
  await dialog.getByRole("button", { name: "Create task" }).click();
  await expect(dialog).toHaveCount(0);
  const conn = await db();
  try {
    const [rows] = await conn.query<RowDataPacket[]>("SELECT description FROM tasks WHERE title = ?", [`Site visit ${tag}`]);
    expect(String(rows[0]?.description)).toContain("Check the north gate and the weighbridge.");
  } finally {
    await conn.end();
  }
});

test("language: change mid-session restarts in the new language and is remembered; an unsupported language and no locale ask for a choice", async ({ page, context }) => {
  await resetVoice("E2E_STAFF", { noticeSeen: true });
  await as(context, "E2E_STAFF");
  await page.addInitScript(installMock, { languages: ["fr-FR"] });
  const { title } = await openCalendarEntry(page);
  await title.click();
  await mic(page).click();
  // No language from the browser fits: the selector is shown first.
  await expect(status(page)).toHaveText("Choose a language");
  await page.getByTestId("voice-language").selectOption("en-IN");
  await expect(status(page)).toHaveText("Listening");
  await page.getByTestId("voice-language").selectOption("ta-IN");
  await expect.poll(() => voiceLog(page)).toContain("start:ta-IN:service");
  await expect(status(page)).toHaveText("Listening");
  await say(page, [["வணக்கம் team", true]]);
  await expect(title).toHaveValue("வணக்கம் team");
  await expect.poll(() => userSetting("E2E_STAFF", "voice.language")).toBe("ta-IN");
  // The browser can't do this language: say so, offer the selector.
  await voiceError(page, "language-not-supported");
  await expect(status(page)).toHaveText("Tamil isn't available");
  await expect(page.getByTestId("voice-language")).toBeVisible();
  // Remembered on the account.
  await page.reload();
  await page.getByText("Add a personal entry").click();
  await page.getByRole("form", { name: "New entry" }).getByLabel("Title").click();
  await mic(page).click();
  await expect(page.getByTestId("voice-language")).toHaveValue("ta-IN");
});

test("browser and network errors, no speech, and Try again", async ({ page, context }) => {
  await resetVoice("E2E_STAFF", { noticeSeen: true });
  await as(context, "E2E_STAFF");
  await page.addInitScript(installMock, {});
  const { title } = await openCalendarEntry(page);
  await startListening(page, title);
  await voiceError(page, "network");
  await expect(status(page)).toHaveText("Speech service not reachable");
  await page.getByTestId("voice-retry").click();
  await expect(status(page)).toHaveText("Listening");
  await voiceError(page, "audio-capture");
  await expect(status(page)).toHaveText("No microphone found");
  await page.getByTestId("voice-retry").click();
  await expect(status(page)).toHaveText("Listening");
  await voiceError(page, "bad-grammar");
  await expect(status(page)).toHaveText("Dictation stopped");
  await page.getByTestId("voice-retry").click();
  await expect(status(page)).toHaveText("Listening");
  await page.evaluate(() => (window as unknown as VoiceWindow).__voice.end());
  await expect(status(page)).toHaveText("No speech heard");
  await expect(title).toHaveValue("");
});

test("pause and resume, keyboard start / stop, Escape, and accessibility in dark mode", async ({ page, context }) => {
  await resetVoice("E2E_STAFF", { noticeSeen: true });
  await as(context, "E2E_STAFF");
  await page.addInitScript(installMock, {});
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  const { notes } = await openCalendarEntry(page);
  await notes.click();
  await page.keyboard.press("Control+Shift+Space");
  await expect(status(page)).toHaveText("Listening");
  await expect(notes).toBeFocused();
  await expect(page.getByRole("button", { name: "Dictate" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("group", { name: "Voice dictation" }).getByRole("status")).toHaveText("Listening");
  expect(await axe(page)).toEqual([]);
  await page.getByTestId("voice-pause").click();
  await expect(status(page)).toHaveText("Paused");
  await page.getByTestId("voice-resume").click();
  await expect(status(page)).toHaveText("Listening");
  await say(page, [["after the pause", true]]);
  await expect(notes).toHaveValue("After the pause");
  await page.keyboard.press("Escape");
  await expect(status(page)).toHaveText(/Done|Stopped/);
  await notes.click();
  await page.keyboard.press("Control+Shift+Space");
  await expect(status(page)).toHaveText("Listening");
  await page.keyboard.press("Control+Shift+Space");
  await expect(status(page)).toHaveText(/Stopped|Done/);
  await page.emulateMedia({ colorScheme: "light", reducedMotion: null });
});

test("one session: a second field's microphone ends the first; closing the window (unmount) and a route change stop listening", async ({ page, context }) => {
  await resetVoice("E2E_STAFF", { noticeSeen: true });
  await as(context, "E2E_STAFF");
  await page.addInitScript(installMock, {});
  const { dialog, title, description } = await openCreateTask(page);
  await startListening(page, title);
  // Multiple mic instances: starting in another field ends the first session.
  await description.click();
  await page.keyboard.press("Control+Shift+Space");
  await expect(status(page)).toHaveText("Listening");
  await expect.poll(async () => (await page.evaluate(() => (window as unknown as VoiceWindow).__voice.control.instances.map((item) => item.aborted)))).toEqual([true, false]);
  await expect(mic(page)).toHaveCount(1);
  // The window closes (the field unmounts): listening stops at once.
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  const discard = page.getByRole("button", { name: /Discard/ });
  if (await discard.isVisible().catch(() => false)) await discard.click();
  await expect(dialog).toHaveCount(0);
  await expect(panel(page)).toHaveCount(0);
  await expect.poll(async () => (await page.evaluate(() => (window as unknown as VoiceWindow).__voice.control.instances.map((item) => item.aborted)))).toEqual([true, true]);

  // A route change stops it too.
  const { title: entryTitle } = await openCalendarEntry(page);
  await startListening(page, entryTitle);
  // A client-side navigation (the same page script, so the mock's record survives).
  await page.locator('a[href="/users/inbox"]').first().click();
  await page.waitForURL(/\/users\/inbox/);
  await expect(panel(page)).toHaveCount(0);
  await expect.poll(async () => (await page.evaluate(() => (window as unknown as VoiceWindow).__voice.control.instances.at(-1)?.aborted))).toBe(true);
});

test("a field that becomes disabled stops dictation; excluded fields have no microphone", async ({ page, context }) => {
  await resetVoice("E2E_STAFF", { noticeSeen: true });
  await setting("voice.excluded_fields", "notes");
  await as(context, "E2E_STAFF");
  await page.addInitScript(installMock, {});
  const { title, notes } = await openCalendarEntry(page);
  // Central exclusion (Admin's list): no microphone in Notes.
  await notes.click();
  await expect(mic(page)).toHaveCount(0);
  // A date picker's typed box (numeric) has none either.
  await page.getByRole("form", { name: "New entry" }).locator('input[type="time"]').first().focus();
  await expect(mic(page)).toHaveCount(0);
  await startListening(page, title);
  await title.evaluate((element) => ((element as HTMLInputElement).disabled = true));
  await expect(status(page)).toHaveText("The field closed", { timeout: 5000 });
  await setting("voice.excluded_fields", null);
});

test("Admin switch off: no microphone anywhere", async ({ page, context }) => {
  await resetVoice("E2E_STAFF", { noticeSeen: true });
  await setting("voice.enabled", "OFF");
  try {
    await as(context, "E2E_STAFF");
    await page.addInitScript(installMock, {});
    const { title } = await openCalendarEntry(page);
    await title.click();
    await page.keyboard.press("Control+Shift+Space");
    await expect(mic(page)).toHaveCount(0);
    await expect(panel(page)).toHaveCount(0);
  } finally {
    await setting("voice.enabled", null);
  }
});

test("on-device first, and On-device only never falls back to the browser's service", async ({ page, context }) => {
  // Automatic + on-device available: no notice, recognised locally.
  await resetVoice("E2E_STAFF");
  await as(context, "E2E_STAFF");
  await page.addInitScript(installMock, { availability: "available", languages: ["en-IN"] } as MockOptions);
  let { title } = await openCalendarEntry(page);
  await startListening(page, title);
  await expect(status(page)).toHaveText("Listening (on this device)");
  expect(await voiceLog(page)).toEqual(["start:en-IN:local"]);
  await page.getByTestId("voice-stop").click();

  // On-device only, not available: says so; nothing starts.
  await setting("voice.privacy_mode", "ON_DEVICE_ONLY");
  try {
    const strict = await context.newPage();
    await strict.addInitScript(installMock, { availability: "unavailable", languages: ["en-IN"] } as MockOptions);
    await strict.goto("/users/calendar");
    await strict.getByText("Add a personal entry").click();
    title = strict.getByRole("form", { name: "New entry" }).getByLabel("Title");
    await title.click();
    await mic(strict).click();
    await expect(status(strict)).toHaveText("Not available on this device");
    await expect(strict.getByTestId("voice-detail")).toContainText("on-device dictation only");
    expect(await voiceLog(strict)).toEqual([]);
    await strict.close();

    // On-device only, downloadable: the person downloads the pack, then it listens locally.
    const pack = await context.newPage();
    await pack.addInitScript(installMock, { availability: "downloadable", languages: ["en-IN"] } as MockOptions);
    await pack.goto("/users/calendar");
    await pack.getByText("Add a personal entry").click();
    title = pack.getByRole("form", { name: "New entry" }).getByLabel("Title");
    await title.click();
    await mic(pack).click();
    await expect(status(pack)).toHaveText("English (India) speech pack needed");
    await pack.getByTestId("voice-download").click();
    await expect(status(pack)).toHaveText("Listening (on this device)");
    expect(await voiceLog(pack)).toEqual(["install", "start:en-IN:local"]);
    await pack.close();
  } finally {
    await setting("voice.privacy_mode", null);
  }
});

test("contenteditable (AI rules) and Admin's settings page (direct call refused for staff)", async ({ page, context }) => {
  await resetVoice("E2E_ADMIN", { noticeSeen: true });
  await as(context, "E2E_ADMIN");
  await page.addInitScript(installMock, {});
  await page.goto("/admin/setup/ai-rules");
  const rules = page.getByRole("textbox", { name: /AI rules for/ });
  await rules.click();
  await page.keyboard.press("End");
  await mic(page).click();
  await expect(status(page)).toHaveText("Listening");
  await say(page, [[`dealers are accounts ${tag}`, true]]);
  await expect(rules).toContainText(`ealers are accounts ${tag}`);
  await page.getByTestId("voice-stop").click();

  await page.goto("/admin/setup/voice-dictation");
  const settings = page.getByTestId("voice-settings");
  await expect(settings).toBeVisible();
  await settings.getByLabel(/On-device only/).check();
  await settings.getByRole("button", { name: "Save" }).click();
  await expect(settings).toContainText("Saved");
  const conn = await db();
  try {
    const [rows] = await conn.query<RowDataPacket[]>("SELECT value FROM system_settings WHERE setting_key = 'voice.privacy_mode'");
    expect(rows[0]?.value).toBe("ON_DEVICE_ONLY");
  } finally {
    await conn.end();
  }
  // The exclusions box itself is opted out.
  await settings.getByLabel(/Fields without a microphone/).click();
  await expect(mic(page)).toHaveCount(0);
  await shot(page, page.locator("main"), "6-admin-settings");
  await phoneShot(page, "6-admin-settings");
  expect(await axe(page)).toEqual([]);
  await settings.getByLabel(/^Automatic/).check();
  await settings.getByRole("button", { name: "Save" }).click();
  await expect(settings).toContainText("Saved");

  await as(context, "E2E_STAFF");
  const response = await page.goto("/admin/setup/voice-dictation");
  expect(response?.status()).toBe(404);
});

test("phone: the microphone stays inside the field and the panel on screen", async ({ page, context }) => {
  await resetVoice("E2E_STAFF", { noticeSeen: true });
  await as(context, "E2E_STAFF");
  await page.addInitScript(installMock, {});
  await page.setViewportSize({ width: 390, height: 844 });
  const { title } = await openCalendarEntry(page);
  await title.click();
  const field = await title.boundingBox();
  const spot = await mic(page).boundingBox();
  expect(spot!.x + spot!.width).toBeLessThanOrEqual(field!.x + field!.width);
  expect(spot!.y).toBeGreaterThanOrEqual(field!.y);
  expect(spot!.y + spot!.height).toBeLessThanOrEqual(field!.y + field!.height + 0.5);
  await mic(page).click();
  await expect(status(page)).toHaveText("Listening");
  const box = await panel(page).boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  expect(box!.y + box!.height).toBeLessThanOrEqual(844);
  await say(page, [["from my phone", true]]);
  await expect(title).toHaveValue("From my phone");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/2-listening-phone.png` });
});
