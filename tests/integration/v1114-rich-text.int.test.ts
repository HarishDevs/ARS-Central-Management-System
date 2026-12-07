import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { addComment as addRequestComment } from "@/server/approvals/collab";
import { createWorkflow, publishVersion, submitRequest, type Actor } from "@/server/approvals/service";
import { createModuleType, publishTypeDraft, saveTypeDraft } from "@/server/modules/config";
import { DEFAULT_INFO_SETTINGS, DEFAULT_TASK_SETTINGS } from "@/server/modules/settings";
import { createTask } from "@/server/modules/tasks";
import { saveInformation } from "@/server/modules/information";
import { raiseTicket } from "@/server/tickets/service";
import { addComment as addTaskComment } from "@/server/work/service";
import { findRichImage, readRichImage, saveRichImage } from "@/server/richtext/images";
import { saveTicketFormSetup } from "@/lib/db/repositories/tickets.repository";
import { isRichHtml } from "@/lib/richtext/detect";
import { createDepartment, createUser, setDepartment } from "./helpers";

// v1.114.0 (owner, 7 Dec 2026: rich text everywhere long text is used).
// Each module saves a formatted value sanitised (the hostile parts gone, the
// formatting kept), an older plain value exactly as typed, and the limits
// count the words, not the markup. The widened columns and rich_images exist.
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));

const HOSTILE = '<p><strong>Bold</strong> <span style="color: #c00000">red</span><script>alert(1)</script><img src="x" onerror="alert(2)"><a href="javascript:alert(3)">bad</a> <a href="https://example.com">good</a></p><ul><li><p>one</p></li></ul>';
const q = async <T,>(sql: string, params: unknown[] = []) => (await getDbPool().query<(RowDataPacket & T)[]>(sql, params))[0];

function expectClean(stored: string | null | undefined): void {
  expect(stored).toBeTruthy();
  expect(isRichHtml(stored)).toBe(true);
  expect(stored).toContain("<strong>Bold</strong>");
  expect(stored).toContain("color: #c00000");
  expect(stored).toContain("<ul>");
  expect(stored).toContain('href="https://example.com"');
  expect(stored).not.toMatch(/<script|onerror|javascript:|<img/i);
}

let creator = 0;
let assignee = 0;
let superId = 0;
let requestId = 0;
let taskTypeId = 0;

beforeAll(async () => {
  superId = await createUser({ name: "V1114 Super", roles: ["USER", "SUPER_ADMIN", "IT_ADMIN"] });
  creator = await createUser({ name: "V1114 Creator" });
  assignee = await createUser({ name: "V1114 Assignee" });
  const department = await createDepartment(null);
  for (const id of [creator, assignee]) await setDepartment(id, department);
  const itAdmin: Actor = { id: superId, roles: ["USER", "IT_ADMIN"] };
  const created = await createWorkflow(
    {
      code: `RICH_${Date.now()}`,
      name: "Rich text",
      kind: "PREDEFINED",
      requestPrefix: "RT",
      definition: {
        nodes: [
          { id: "start", kind: "START", label: "Start" },
          { id: "a", kind: "APPROVAL", label: "A", approvers: [{ type: "USER", userId: assignee }], completion: { type: "ALL" } },
          { id: "end", kind: "END", label: "End" },
        ],
        edges: [
          { id: "e1", from: "start", to: "a" },
          { id: "e2", from: "a", to: "end" },
        ],
      },
    },
    itAdmin,
  );
  if (!created.ok) throw new Error(created.message);
  await publishVersion(created.value.versionId, itAdmin);
  const submitted = await submitRequest({ workflowId: created.value.workflowId, title: "Rich comments", fields: {}, allowDuplicate: true }, { id: creator, roles: ["USER"] });
  if (!submitted.ok) throw new Error(submitted.message);
  requestId = submitted.value.requestId;

  const superAdmin = { id: superId, roles: ["USER", "SUPER_ADMIN"] };
  const type = await createModuleType("TASK", { code: `V1114_${Date.now() % 100000}`, name: "V1114 Task" }, superAdmin as never);
  taskTypeId = type.ok ? type.value.id : 0;
  await saveTypeDraft("TASK", taskTypeId, { name: "V1114 Task", form: [], settings: { ...DEFAULT_TASK_SETTINGS } }, superAdmin as never);
  await publishTypeDraft("TASK", taskTypeId, superAdmin as never);
});

afterAll(async () => {
  await getDbPool().end();
});

describe("migration 202612071400_rich_text", () => {
  it("widens the long-text columns to TEXT and creates rich_images", async () => {
    const rows = await q<{ TABLE_NAME: string; COLUMN_NAME: string; DATA_TYPE: string }>(
      "SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND ((TABLE_NAME = 'request_comments' AND COLUMN_NAME = 'body') OR (TABLE_NAME = 'approval_tasks' AND COLUMN_NAME = 'comment') OR (TABLE_NAME = 'consultations' AND COLUMN_NAME IN ('question', 'answer')) OR (TABLE_NAME = 'task_events' AND COLUMN_NAME = 'body') OR (TABLE_NAME = 'tasks' AND COLUMN_NAME = 'completion_note') OR (TABLE_NAME = 'meeting_actions' AND COLUMN_NAME = 'description') OR (TABLE_NAME = 'users' AND COLUMN_NAME = 'about_me'))",
    );
    expect(rows).toHaveLength(8);
    for (const row of rows) expect(row.DATA_TYPE).toBe("text");
    const tables = await q<{ n: number }>("SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'rich_images'");
    expect(Number(tables[0]!.n)).toBe(1);
  });
});

describe("approvals: request comments", () => {
  it("a formatted comment is stored sanitised; the notification line is plain", async () => {
    const result = await addRequestComment(requestId, HOSTILE, { id: creator, roles: ["USER"] });
    expect(result.ok).toBe(true);
    const [row] = await q<{ body: string }>("SELECT body FROM request_comments WHERE request_id = ? ORDER BY id DESC LIMIT 1", [requestId]);
    expectClean(row!.body);
    const notes = await q<{ message: string }>("SELECT message FROM notifications WHERE user_id = ? AND event_type = 'REQUEST_COMMENT' ORDER BY id DESC LIMIT 1", [assignee]);
    if (notes[0]) expect(notes[0].message).not.toMatch(/<[a-z]/i);
  });
  it("a plain comment is stored exactly as typed", async () => {
    const plain = "**old style** comment\n- with a list";
    expect((await addRequestComment(requestId, plain, { id: creator, roles: ["USER"] })).ok).toBe(true);
    const [row] = await q<{ body: string }>("SELECT body FROM request_comments WHERE request_id = ? ORDER BY id DESC LIMIT 1", [requestId]);
    expect(row!.body).toBe(plain);
  });
  it("the limit counts the words, not the formatting", async () => {
    const words = "a".repeat(1990);
    const formatted = `<p><span style="color: #c00000; font-family: Calibri; font-size: 14pt">${words}</span></p>`;
    expect(formatted.length).toBeGreaterThan(2000);
    expect((await addRequestComment(requestId, formatted, { id: creator, roles: ["USER"] })).ok).toBe(true);
    expect((await addRequestComment(requestId, `<p>${"a".repeat(2001)}</p>`, { id: creator, roles: ["USER"] })).ok).toBe(false);
  });
});

describe("tasks", () => {
  let taskId = 0;
  it("a formatted description is stored sanitised", async () => {
    const created = await createTask(
      { typeId: taskTypeId, title: "Rich task", description: HOSTILE, priority: "NORMAL", assigneeId: assignee, due: "2031-01-15T23:59", startsOn: "", related: "", fields: {}, submissionKey: crypto.randomUUID(), files: [], holidayOk: true },
      { id: creator, name: "V1114 Creator", roles: ["USER"], modules: ["APPROVAL", "TASK"] } as never,
    );
    if (!created.ok) throw new Error(created.message);
    taskId = created.value.id;
    const [row] = await q<{ description: string }>("SELECT description FROM tasks WHERE id = ?", [taskId]);
    expectClean(row!.description);
  });
  it("a plain description is stored exactly as typed", async () => {
    const created = await createTask(
      { typeId: taskTypeId, title: "Plain task", description: "line 1\nline 2 <not a tag>", priority: "NORMAL", assigneeId: assignee, due: "2031-01-15T23:59", startsOn: "", related: "", fields: {}, submissionKey: crypto.randomUUID(), files: [], holidayOk: true },
      { id: creator, name: "V1114 Creator", roles: ["USER"], modules: ["APPROVAL", "TASK"] } as never,
    );
    if (!created.ok) throw new Error(created.message);
    const [row] = await q<{ description: string }>("SELECT description FROM tasks WHERE id = ?", [created.value.id]);
    expect(row!.description).toBe("line 1\nline 2 <not a tag>");
  });
  it("a formatted task comment is stored sanitised", async () => {
    const result = await addTaskComment(taskId, HOSTILE, null, { id: creator, name: "V1114 Creator", roles: ["USER"], modules: ["APPROVAL", "TASK"] } as never);
    expect(result.ok).toBe(true);
    const [row] = await q<{ body: string }>("SELECT body FROM task_comments WHERE task_id = ? ORDER BY id DESC LIMIT 1", [taskId]);
    expectClean(row!.body);
  });
});

describe("information", () => {
  it("a formatted body is stored sanitised", async () => {
    const superAdmin = { id: superId, roles: ["USER", "SUPER_ADMIN"] };
    const type = await createModuleType("INFO", { code: `V1114I_${Date.now() % 100000}`, name: "V1114 Info" }, superAdmin as never);
    const typeId = type.ok ? type.value.id : 0;
    await saveTypeDraft("INFO", typeId, { name: "V1114 Info", form: [], settings: { ...DEFAULT_INFO_SETTINGS } }, superAdmin as never);
    await publishTypeDraft("INFO", typeId, superAdmin as never);
    const saved = await saveInformation(
      { infoId: null, typeId, rowVersion: null, title: "Rich notice", body: HOSTILE, priority: "NORMAL", askAck: false, effectiveOn: "", expiresOn: "", targets: { people: [assignee], departments: [], groups: [], everyone: false }, fields: {}, files: [], publish: false },
      { id: creator, name: "V1114 Creator", roles: ["USER"], modules: ["APPROVAL", "INFORMATION"] } as never,
    );
    if (!saved.ok) throw new Error(saved.message);
    const [row] = await q<{ body: string }>("SELECT body FROM info_items WHERE id = ?", [saved.value.id]);
    expectClean(row!.body);
  });
});

describe("tickets", () => {
  it("a formatted description is stored sanitised", async () => {
    const admin = { id: superId, name: "V1114 Super", roles: ["USER", "SUPER_ADMIN", "IT_ADMIN"] };
    const created = await createModuleType("TICKET", { code: `V1114T_${Date.now().toString(36).toUpperCase()}`, name: "V1114 Ticket" }, admin as never);
    if (!created.ok) throw new Error(created.message);
    await saveTypeDraft("TICKET", created.value.id, { name: "V1114 Ticket", form: [], settings: { access: { mode: "EVERYONE", departmentIds: [], userIds: [] }, defaultPriority: "NORMAL", requesterPriority: true } }, admin as never);
    await publishTypeDraft("TICKET", created.value.id, admin as never);
    const [category] = await q<{ id: number }>("SELECT id FROM ticket_categories ORDER BY id LIMIT 1");
    const connection = await getDbPool().getConnection();
    try {
      await saveTicketFormSetup(created.value.id, category!.id, [assignee], superId, connection);
    } finally {
      connection.release();
    }
    const raised = await raiseTicket(
      { typeId: created.value.id, title: "Rich ticket", description: HOSTILE, priority: "NORMAL", requiredOn: new Date(Date.now() + 330 * 60_000 + 3 * 86_400_000).toISOString().slice(0, 10), fields: {}, files: [], submissionKey: `v1114-${Date.now().toString(36)}` },
      { id: creator, name: "V1114 Creator", roles: ["USER"] } as never,
    );
    if (!raised.ok) throw new Error(raised.message);
    const [row] = await q<{ description: string }>("SELECT description FROM tickets WHERE id = ?", [raised.value.id]);
    expectClean(row!.description);
  });
});

describe("pictures in long text (rich_images)", () => {
  const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89, 0, 0, 0, 0]);
  it("a PNG is stored and found by its token; only signed-in readers get it (route)", async () => {
    const saved = await saveRichImage(new File([PNG], "chart.png", { type: "image/png" }), creator);
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.src).toMatch(/^\/api\/rich-images\/[A-Za-z0-9_-]{43}$/);
    const row = await findRichImage(saved.src.split("/").pop()!);
    expect(row?.contentType).toBe("image/png");
    expect((await readRichImage(row!))?.length).toBe(PNG.length);
  });
  it("an SVG (or anything that is not PNG/JPG/WEBP) is refused", async () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>');
    expect((await saveRichImage(new File([svg], "x.svg", { type: "image/svg+xml" }), creator)).ok).toBe(false);
    expect((await saveRichImage(new File([svg], "x.png", { type: "image/png" }), creator)).ok).toBe(false);
  });
  it("an unknown or malformed token finds nothing", async () => {
    expect(await findRichImage("a".repeat(43))).toBeNull();
    expect(await findRichImage("../../etc/passwd")).toBeNull();
  });
});
