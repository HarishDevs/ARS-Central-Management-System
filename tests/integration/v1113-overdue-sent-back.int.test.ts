import { beforeAll, describe, expect, it, vi } from "vitest";
import { getDbPool } from "@/lib/db/client";
import { clearSetting, upsertSetting } from "@/lib/db/repositories/settings.repository";
import { createWorkflow, decideTask, publishVersion, recallRequest, resubmitRequest, submitRequest, type Actor } from "@/server/approvals/service";
import { pdfTexts } from "@/tests/helpers/pdf-text";
import { createUser, pendingTaskKey } from "./helpers";

// v1.113.0 (D-660..D-662): requests sent back for changes in the daily overdue
// report, on real MySQL: listed for the requester (never the approver) once the
// respond-by day (N working days after the India day it was sent back) has
// passed, with when, by whom, the step and the days waiting; the same item in
// the person's report, the PDF, the WhatsApp values and the manager's team
// report; a recalled request (the requester's own), a resubmitted one and a
// binned one are not listed; the setting moves the day; Executive → Management
// Attention keeps its five modules.
// v1.127.0 (D-766): a send-back now carries the respond-by moment the approver
// chose (tested in v1127-changes-task.int.test.ts); these requests model ones
// sent back before v1.127.0 (no respond-by on them), which keep this day rule.
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));

const { collectOverdue, collectSentBack } = await import("@/server/reports/overdue/collect");
const { buildPersonReport, buildTeamReport, renderReport, loadOverdueSettings } = await import("@/server/reports/overdue/service");
const { individualVariables } = await import("@/server/reports/overdue/team");
const { itemsFor } = await import("@/server/reports/overdue/model");

const db = () => getDbPool();
const tag = Date.now().toString(36).toUpperCase();
const p = {} as Record<"admin" | "approver" | "boss" | "requester" | "other", Actor>;
const ids: Record<string, number> = {};
let workflowId = 0;
// Far enough ahead that 2 working days have passed whatever today is (weekly offs, holidays).
const LATER = new Date(Date.now() + 15 * 86_400_000);

async function raise(who: Actor, title: string): Promise<number> {
  const result = await submitRequest({ workflowId, title, fields: {}, allowDuplicate: true }, who);
  if (!result.ok) throw new Error(result.message);
  return result.value.requestId;
}
async function sendBack(requestId: number): Promise<void> {
  const result = await decideTask({ requestId, taskKey: await pendingTaskKey(requestId, p.approver.id), decision: "REQUEST_CHANGES", comment: "Attach the quote" }, p.approver);
  if (!result.ok) throw new Error(result.message);
}

beforeAll(async () => {
  const actor = async (name: string, extra: Parameters<typeof createUser>[0] = {}, roles: Actor["roles"] = ["USER"]) => ({ id: await createUser({ name, roles: [...roles] as never, ...extra }), roles });
  p.admin = await actor(`SB Admin ${tag}`, {}, ["USER", "IT_ADMIN", "SUPER_ADMIN"]);
  p.approver = await actor(`SB Approver ${tag}`);
  p.boss = await actor(`SB Boss ${tag}`);
  p.requester = await actor(`SB Requester ${tag}`, { managerId: p.boss.id });
  p.other = await actor(`SB Other ${tag}`);
  const created = await createWorkflow(
    {
      code: `SB_${tag}`,
      name: `V1113 sent back ${tag}`,
      kind: "PREDEFINED",
      requestPrefix: "SB",
      form: [{ key: "note", label: "Note", type: "TEXT", required: false }],
      definition: {
        nodes: [
          { id: "start", kind: "START", label: "Start" },
          { id: "fin", kind: "APPROVAL", label: "Finance check", approvers: [{ type: "USER", userId: p.approver.id }], completion: { type: "ALL" } },
          { id: "end", kind: "END", label: "End" },
        ],
        edges: [
          { id: "e1", from: "start", to: "fin" },
          { id: "e2", from: "fin", to: "end" },
        ],
      },
    },
    p.admin,
  );
  if (!created.ok) throw new Error(created.message);
  await publishVersion(created.value.versionId, p.admin);
  workflowId = created.value.workflowId;

  ids.sentBack = await raise(p.requester, "SB sent back");
  await sendBack(ids.sentBack);
  ids.resubmitted = await raise(p.requester, "SB resubmitted");
  await sendBack(ids.resubmitted);
  const again = await resubmitRequest({ requestId: ids.resubmitted }, p.requester);
  if (!again.ok) throw new Error(again.message);
  ids.recalled = await raise(p.requester, "SB recalled");
  const recalled = await recallRequest({ requestId: ids.recalled, reason: "Fix a typo" }, p.requester);
  if (!recalled.ok) throw new Error(recalled.message);
  ids.binned = await raise(p.requester, "SB binned");
  await sendBack(ids.binned);
  await db().query("UPDATE approval_requests SET deleted_at = CURRENT_TIMESTAMP WHERE id = ?", [ids.binned]);
  ids.otherSentBack = await raise(p.other, "SB other");
  await sendBack(ids.otherSentBack);
  await db().query("UPDATE approval_requests SET state_json = JSON_REMOVE(state_json, '$.changesRequested.respondBy') WHERE id IN (?)", [[ids.sentBack, ids.binned, ids.otherSentBack]]);
  await db().query("UPDATE approval_tasks SET respond_by_at = NULL WHERE request_id IN (?)", [[ids.sentBack, ids.binned, ids.otherSentBack]]);
});

describe("Sent Back for Changes in the overdue report", () => {
  it("not listed before the respond-by day has passed", async () => {
    expect(await collectSentBack(new Date(), [p.requester.id])).toEqual([]);
  });
  it("listed for the requester only: request, subject, sent back by, step, sent back on, days waiting", async () => {
    const items = await collectSentBack(LATER, [p.requester.id, p.approver.id]);
    expect(items.map((item) => item.key)).toEqual([`SENT_BACK:${ids.sentBack}`]);
    const item = items[0]!;
    expect(item).toMatchObject({ module: "SENT_BACK", ownerIds: [p.requester.id], title: "SB sent back", level: "Finance check", sentBackBy: `SB Approver ${tag}`, dueIsDay: true, path: `/users/requests/${ids.sentBack}` });
    expect(Math.abs(item.sentBackAt!.getTime() - Date.now())).toBeLessThan(10 * 60_000);
    expect(item.dueAt.getTime()).toBeLessThan(LATER.getTime());
  });
  it("the setting moves the respond-by day (30 working days: not yet)", async () => {
    expect(await collectSentBack(LATER, [p.requester.id], undefined, 30)).toEqual([]);
    await upsertSetting({ key: "general.overdue_report_sent_back_days", group: "GENERAL", valueType: "NUMBER", encrypted: false, storedValue: "30", updatedBy: p.admin.id });
    try {
      expect(await collectSentBack(LATER, [p.requester.id])).toEqual([]);
    } finally {
      await clearSetting("general.overdue_report_sent_back_days", p.admin.id);
    }
    expect(await collectSentBack(LATER, [p.requester.id])).toHaveLength(1);
  });
  it("the person's report, its email, PDF and WhatsApp values all hold the section", async () => {
    const { snapshot } = await buildPersonReport(p.requester.id, LATER);
    expect(snapshot).not.toBeNull();
    const section = snapshot!.sections.find((item) => item.module === "SENT_BACK")!;
    expect(section).toMatchObject({ title: "Sent Back for Changes", count: 1 });
    expect(snapshot!.tiles.find((tile) => tile.module === "SENT_BACK")?.count).toBe(1);
    const rendered = await renderReport(snapshot!, true, "https://approval.arssteels.net/logo.png");
    expect(rendered.html).toContain(`data-key="SENT_BACK:${ids.sentBack}"`);
    expect(rendered.text).toContain("Sent Back for Changes (1)");
    expect(pdfTexts(rendered.pdf!).join(" ")).toContain("Sent Back for Changes (1)");
    const items = itemsFor(await collectOverdue(LATER, [p.requester.id]), p.requester.id);
    const values = individualVariables(snapshot!, items, LATER);
    expect(values[2]).toBe(String(snapshot!.total));
    expect(Number(values[3])).toBeGreaterThanOrEqual(1);
  });
  it("the manager's team report counts it under Sent Back", async () => {
    const { team } = await buildTeamReport(p.boss.id, LATER);
    expect(team).not.toBeNull();
    const person = team!.people.find((item) => item.id === p.requester.id)!;
    expect(person.counts.SENT_BACK).toBe(1);
    expect(team!.totals.SENT_BACK).toBe(1);
  });
  it("Executive → Management Attention reads the collector without the section", async () => {
    const items = await collectOverdue(LATER, [p.requester.id], undefined, { sentBack: false });
    expect(items.some((item) => item.module === "SENT_BACK")).toBe(false);
    expect((await loadOverdueSettings()).on).toBeTypeOf("boolean");
  });
});
