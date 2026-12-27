import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import type { ModuleCode } from "@/types/auth";
import { createUser } from "./helpers";

// v1.129.0 (D-801..D-803, D-808): voice dictation's server side, called
// directly on MySQL: the settings (VOICE group: on / off, Automatic or
// On-device only, exclusions) saved from Admin with validation, history and
// audit; who may save them; the person's own language and notice choice.
// No audio or spoken words ever reach the server: these are the only writes.
const state = vi.hoisted(() => ({ user: null as null | { id: number; roles: readonly string[]; modules: readonly ModuleCode[]; name: string; email: string } }));
vi.mock("@/server/authorization/guards", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/authorization/guards")>()),
  requireApiArea: async (area: string) => {
    if (!state.user) throw new Error("UNAUTHENTICATED");
    const needs = area === "superadmin" ? ["SUPER_ADMIN"] : area === "admin" ? ["IT_ADMIN", "SUPER_ADMIN"] : ["USER", "IT_ADMIN", "SUPER_ADMIN"];
    if (!needs.some((role) => state.user!.roles.includes(role))) {
      const error = new Error("Forbidden");
      error.name = "ForbiddenError";
      throw error;
    }
    return { user: state.user, sessionId: "test" };
  },
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

const { loadVoiceConfig } = await import("@/server/voice/settings");
const { saveVoiceSettingsAction } = await import("@/app/admin/setup/voice-dictation/actions");
const { saveVoiceLanguageAction, acknowledgeVoiceNoticeAction } = await import("@/app/users/voice-actions");

const db = () => getDbPool();
const as = (id: number, roles: string[]) => {
  state.user = { id, roles, modules: ["APPROVAL", "TASK"], name: `P${id}`, email: `p${id}@example.test` };
};
const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};
const KEYS = ["voice.enabled", "voice.privacy_mode", "voice.excluded_fields"];
let admin = 0;
let staff = 0;

beforeAll(async () => {
  await db().query("DELETE FROM system_settings WHERE setting_key IN (?)", [KEYS]);
  admin = await createUser({ roles: ["USER", "IT_ADMIN"] });
  staff = await createUser({ roles: ["USER"] });
});
afterAll(async () => {
  await db().query("DELETE FROM system_settings WHERE setting_key IN (?)", [KEYS]);
  state.user = null;
});

describe("v1.129.0 voice dictation settings", () => {
  it("defaults: on, Automatic, no exclusions, Automatic language, notice not yet seen", async () => {
    expect(await loadVoiceConfig(staff)).toEqual({ privacy: "AUTO", excluded: [], language: null, noticeSeen: false });
  });

  it("only IT Admin / Super Admin may save them (direct call)", async () => {
    state.user = null;
    expect(await saveVoiceSettingsAction(null, form({ "voice.enabled": "OFF" }))).toEqual({ ok: false, message: "Not found." });
    as(staff, ["USER"]);
    expect(await saveVoiceSettingsAction(null, form({ "voice.enabled": "OFF" }))).toEqual({ ok: false, message: "Not found." });
    const [rows] = await db().query<RowDataPacket[]>("SELECT setting_key FROM system_settings WHERE setting_key IN (?)", [KEYS]);
    expect(rows).toHaveLength(0);
  });

  it("Admin saves On-device only and exclusions, with history and audit", async () => {
    as(admin, ["USER", "IT_ADMIN"]);
    const result = await saveVoiceSettingsAction(null, form({ "voice.enabled": "ON", "voice.privacy_mode": "ON_DEVICE_ONLY", "voice.excluded_fields": "remarks\r\n#vendor-code" }));
    expect(result.ok).toBe(true);
    expect(await loadVoiceConfig(staff)).toMatchObject({ privacy: "ON_DEVICE_ONLY", excluded: ["remarks", "#vendor-code"] });
    const [history] = await db().query<RowDataPacket[]>("SELECT setting_key FROM settings_change_history WHERE setting_key = 'voice.privacy_mode' AND changed_by = ?", [admin]);
    expect(history.length).toBeGreaterThan(0);
    const [audit] = await db().query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM audit_logs WHERE actor_user_id = ? AND entity_type = 'SETTING' AND entity_id LIKE 'voice.%'", [admin]);
    expect(Number(audit[0]!.n)).toBeGreaterThan(0);
  });

  it("refuses an unknown mode and an unsafe exclusion line", async () => {
    as(admin, ["USER", "IT_ADMIN"]);
    const bad = await saveVoiceSettingsAction(null, form({ "voice.privacy_mode": "CLOUD", "voice.excluded_fields": "ok\n<script>" }));
    expect(bad.ok).toBe(false);
    expect(Object.keys((!bad.ok && bad.fieldErrors) || {})).toEqual(expect.arrayContaining(["voice.privacy_mode", "voice.excluded_fields"]));
    expect((await loadVoiceConfig(staff))?.privacy).toBe("ON_DEVICE_ONLY");
  });

  it("switched off: no dictation for anyone (null config)", async () => {
    as(admin, ["USER", "IT_ADMIN"]);
    expect((await saveVoiceSettingsAction(null, form({ "voice.enabled": "OFF" }))).ok).toBe(true);
    expect(await loadVoiceConfig(staff)).toBeNull();
    expect((await saveVoiceSettingsAction(null, form({ "voice.enabled": "ON", "voice.privacy_mode": "AUTO", "voice.excluded_fields": "" }))).ok).toBe(true);
    expect(await loadVoiceConfig(staff)).toMatchObject({ privacy: "AUTO", excluded: [] });
  });
});

describe("v1.129.0 the person's own choices", () => {
  it("saves the language on their account, only from the list", async () => {
    state.user = null;
    expect(await saveVoiceLanguageAction("ta-IN")).toEqual({ ok: false, message: "Not found." });
    as(staff, ["USER"]);
    expect((await saveVoiceLanguageAction("ta-IN")).ok).toBe(true);
    expect((await loadVoiceConfig(staff))?.language).toBe("ta-IN");
    expect((await saveVoiceLanguageAction("fr-FR")).ok).toBe(false);
    expect((await saveVoiceLanguageAction("auto")).ok).toBe(true);
    expect((await loadVoiceConfig(staff))?.language).toBe("auto");
    // Another person's choice is untouched.
    expect((await loadVoiceConfig(admin))?.language).toBeNull();
  });

  it("remembers that the speech-service notice was read", async () => {
    as(staff, ["USER"]);
    expect((await acknowledgeVoiceNoticeAction()).ok).toBe(true);
    expect((await loadVoiceConfig(staff))?.noticeSeen).toBe(true);
    expect((await loadVoiceConfig(admin))?.noticeSeen).toBe(false);
  });

  it("stores nothing but the language and the notice for the person", async () => {
    const [rows] = await db().query<RowDataPacket[]>("SELECT setting_key FROM user_settings WHERE user_id = ? AND setting_key LIKE 'voice.%' ORDER BY setting_key", [staff]);
    expect(rows.map((row) => row.setting_key)).toEqual(["voice.language", "voice.notice_seen"]);
  });
});
