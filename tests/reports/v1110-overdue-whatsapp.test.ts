import { describe, expect, it, vi } from "vitest";
import { sendTemplateMessage, templateMessagePayload, type SendTemplateInput } from "@/server/integrations/ceoitbox/client";
import type { WhatsAppConfig } from "@/server/settings/values";
import { buildSnapshot, type OverdueItem } from "@/server/reports/overdue/model";
import { buildTeamSnapshot, directManagers, directReports, firstName, individualVariables, managersAbove, NAME_MAX, oldestOverdueDays, SELF_BUTTON, TEAM_BUTTON, teamVariables, type TeamMember } from "@/server/reports/overdue/team";
import { renderTeamPdf, teamIntro, teamSummaryTable } from "@/server/reports/overdue/render-team-pdf";
import { notifyWithDeps, directSendInput, type NotifyDeps, type NotifyInput } from "@/server/notifications/notify";
import { runDeliveryRetriesWithDeps, type RetryDeps } from "@/server/jobs/retry-deliveries";
import { pdfTexts } from "@/tests/helpers/pdf-text";

// v1.110.0 (D-640..D-645): the WhatsApp overdue report's pure parts: the
// CEOITBox payload mapping (header document + URL button; field names not yet
// confirmed: TD-120), the template values (one line, short), the team
// snapshot (only people with overdue items, by name, the whole line below),
// who gets a team summary, the team PDF, and the direct WhatsApp message in
// the notification hub and the retry runner. All names are made up.
const NOW = new Date("2026-12-04T03:30:00Z"); // Fri 4 Dec 2026, 9:00 am India
const BASE = "https://approval.arssteels.net";
let seq = 0;
const item = (owner: number, over: Partial<OverdueItem> = {}): OverdueItem => {
  seq += 1;
  return { key: `TASK:${seq}`, module: "TASKS", ownerIds: [owner], ref: `TSK-${seq}`, title: `Sample task ${seq}`, dueAt: new Date("2026-12-01T06:00:00Z"), path: `/users/tasks/${seq}`, priority: "HIGH", status: "Open", ...over };
};

describe("CEOITBox payload mapping (D-643, TD-120)", () => {
  const base: SendTemplateInput = { to: "+91 98765 43210", templateName: "ars_overdue_report_pdf_v1", language: "en", templateVariables: ["Asha", "4 Dec 2026", "3", "5"], userMessageId: "ars-n9" };
  const doc = { link: `${BASE}/api/overdue-file/${"a".repeat(43)}`, filename: "Overdue_Escalation_Report_2026-12-04.pdf" };

  it("without a header or button the body-only request is unchanged", () => {
    expect(templateMessagePayload(base)).toEqual({ templateName: "ars_overdue_report_pdf_v1", language: "en", to: "919876543210", templateVariables: ["Asha", "4 Dec 2026", "3", "5"], userMessageId: "ars-n9" });
  });

  it("CEOITBOX (default, D-647): fileUrl, and the button value after the body values", () => {
    expect(templateMessagePayload({ ...base, headerDocument: doc, buttonVariables: [SELF_BUTTON] })).toEqual({
      templateName: "ars_overdue_report_pdf_v1",
      language: "en",
      to: "919876543210",
      templateVariables: ["Asha", "4 Dec 2026", "3", "5", "users/overdue"],
      userMessageId: "ars-n9",
      fileUrl: doc.link,
    });
    // the input list is not changed in place (the retry runner reuses it)
    expect(base.templateVariables).toEqual(["Asha", "4 Dec 2026", "3", "5"]);
  });

  it("FLAT (fallback): headerDocument {link, filename} and buttonVariables", () => {
    expect(templateMessagePayload({ ...base, headerDocument: doc, buttonVariables: [SELF_BUTTON], mediaShape: "FLAT" })).toEqual({
      templateName: "ars_overdue_report_pdf_v1",
      language: "en",
      to: "919876543210",
      templateVariables: ["Asha", "4 Dec 2026", "3", "5"],
      userMessageId: "ars-n9",
      headerDocument: doc,
      buttonVariables: ["users/overdue"],
    });
  });

  it("META: Meta's components (header document parameter, url button 0)", () => {
    const payload = templateMessagePayload({ ...base, headerDocument: doc, buttonVariables: [TEAM_BUTTON], mediaShape: "META" });
    expect(payload).not.toHaveProperty("headerDocument");
    expect(payload.components).toEqual([
      { type: "header", parameters: [{ type: "document", document: doc }] },
      { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "users/overdue?scope=team" }] },
    ]);
  });

  it("sendTemplateMessage uses CEOITBOX when no shape is configured", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ id: "1", waMessageId: "wamid.Y" }), { status: 200 }));
    const config: WhatsAppConfig = { baseUrl: "https://ceoitbox.example", phoneId: null, apiKey: "test-key", timeoutMs: 5000, rateLimitPerMinute: 60, retryLimit: 3 };
    await sendTemplateMessage(config, { ...base, headerDocument: doc, buttonVariables: [TEAM_BUTTON] }, { fetch: fetcher as unknown as typeof fetch, tryConsumeRateLimit: async () => true });
    const sent = JSON.parse(String((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(sent).toMatchObject({ fileUrl: doc.link, templateVariables: ["Asha", "4 Dec 2026", "3", "5", "users/overdue?scope=team"] });
    expect(sent).not.toHaveProperty("components");
    expect(sent).not.toHaveProperty("headerDocument");
  });

  it("sendTemplateMessage posts the mapped body with the configured shape", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ id: "1", waMessageId: "wamid.X" }), { status: 200 }));
    const config: WhatsAppConfig = { baseUrl: "https://ceoitbox.example", phoneId: null, apiKey: "test-key", timeoutMs: 5000, rateLimitPerMinute: 60, retryLimit: 3, mediaShape: "META" };
    const result = await sendTemplateMessage(config, { ...base, headerDocument: doc, buttonVariables: [SELF_BUTTON] }, { fetch: fetcher as unknown as typeof fetch, tryConsumeRateLimit: async () => true });
    expect(result.waMessageId).toBe("wamid.X");
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://ceoitbox.example/api/v1/whatsapp/sendMessage");
    const sent = JSON.parse(String(init.body));
    expect(sent.components).toHaveLength(2);
    expect(sent.templateVariables).toEqual(["Asha", "4 Dec 2026", "3", "5"]);
  });
});

describe("template values (D-642)", () => {
  it("individual: first name, date, count, days the oldest is overdue", () => {
    const items = [item(1, { dueAt: new Date("2026-11-29T06:00:00Z") }), item(1), item(1, { module: "TICKETS", key: "TICKET:1", dueIsDay: true, dueAt: new Date("2026-11-27T00:00:00Z") })];
    const snapshot = buildSnapshot({ recipient: { id: 1, name: "Asha  Rani Verma" }, cc: null, items, now: NOW, baseUrl: BASE })!;
    expect(oldestOverdueDays(items, NOW)).toBe(7);
    expect(individualVariables(snapshot, items, NOW)).toEqual(["Asha", "4 Dec 2026", "3", "7"]);
  });

  it("values never hold a new line or tab, are never empty, and stay short", () => {
    const long = `Very\nLong\t${"N".repeat(200)}`;
    const items = [item(2), item(3), item(3)];
    const members: TeamMember[] = [
      { id: 2, name: long, reportsTo: "Boss" },
      { id: 3, name: `Zed ${"Q".repeat(150)}`, reportsTo: "Boss" },
    ];
    const team = buildTeamSnapshot({ manager: { id: 9, name: "\n\n" }, members, items, now: NOW, baseUrl: BASE })!;
    const self = individualVariables(buildSnapshot({ recipient: { id: 2, name: long }, cc: null, items: [items[0]!], now: NOW, baseUrl: BASE })!, [items[0]!], NOW);
    for (const values of [teamVariables(team), self]) {
      for (const value of values) {
        expect(value).not.toMatch(/[\n\t]|\s{5,}/);
        expect(value.length).toBeGreaterThan(0);
        expect(value.length).toBeLessThanOrEqual(NAME_MAX);
      }
      // with the approved body (well under 800 characters) the message stays under 1,024
      expect(values.join("").length).toBeLessThan(200);
    }
    expect(teamVariables(team)[0]).toBe("-");
  });

  it("first name of a name", () => {
    expect(firstName("  Ravi Kumar ")).toBe("Ravi");
    expect(firstName("Meena")).toBe("Meena");
  });
});

// v1.113.0 (D-663): the daily report's team is the direct reports (DIRECT, the
// default); these fixtures pass the members in, so they still hold a level-2
// person; the WHOLE reach (the page's "Whole team") keeps "Reports To".
describe("team snapshot (D-641; D-663 direct reports, WHOLE = D-538)", () => {
  const members: TeamMember[] = [
    { id: 11, name: "Ravi Kumar", reportsTo: "Suresh Babu" },
    { id: 12, name: "Meena Iyer", reportsTo: "Suresh Babu" },
    { id: 13, name: "Arjun Nair", reportsTo: "Meena Iyer" }, // level 2
    { id: 14, name: "Clean Person", reportsTo: "Suresh Babu" }, // nothing overdue
  ];
  const items = [
    item(11),
    item(11, { module: "APPROVALS", key: "APPROVAL:1" }),
    item(12),
    item(12),
    item(13),
    item(13, { module: "PROJECTS", key: "TASK:p1", project: { id: 5, name: "Sample Warehouse" } }),
    item(99), // someone outside the team
    item(10), // the manager's own item: not in the team report
  ];

  it("lists only people with overdue items, by name, with per-module counts and totals", () => {
    const team = buildTeamSnapshot({ manager: { id: 10, name: "Suresh Babu" }, members: [...members, { id: 10, name: "Suresh Babu", reportsTo: null }], items, now: NOW, baseUrl: BASE })!;
    expect(team.people.map((person) => person.name)).toEqual(["Arjun Nair", "Meena Iyer", "Ravi Kumar"]);
    expect(team.total).toBe(6);
    expect(team.totals).toEqual({ APPROVALS: 1, SENT_BACK: 0, TASKS: 4, PROJECTS: 1, TICKETS: 0, MEETINGS: 0 }); // v1.113.0: SENT_BACK added (D-660)
    expect(team.people.find((person) => person.id === 13)?.counts.PROJECTS).toBe(1);
    // ties at 2 items: by name
    expect(team.top).toEqual({ id: 13, name: "Arjun Nair", total: 2 });
    expect(teamVariables(team)).toEqual(["Suresh", "4 Dec 2026", "3", "6", "Arjun Nair", "2"]);
    const summary = teamSummaryTable(team);
    // v1.113.0: the Sent Back column (D-660); no Reports To in the direct-reports report (D-663)
    expect(team.reach).toBe("DIRECT");
    expect(summary.columns).toEqual(["Employee", "Approvals", "Sent Back", "Tasks", "Projects", "Tickets", "Meetings", "Total"]);
    expect(summary.rows.at(-1)?.cells.map((cell) => cell.text)).toEqual(["Total (3 people)", "1", "0", "4", "1", "0", "0", "6"]);
    expect(teamIntro(team)).toContain("(your direct reports)");
    expect(teamIntro(team)).not.toContain("at every level");
    const whole = buildTeamSnapshot({ manager: { id: 10, name: "Suresh Babu" }, members, items, now: NOW, baseUrl: BASE, reach: "WHOLE_TEAM" })!;
    expect(teamSummaryTable(whole).rows.at(-1)?.cells.map((cell) => cell.text)).toEqual(["Total", "3 people", "1", "0", "4", "1", "0", "0", "6"]);
    expect(teamIntro(whole)).toContain("everyone who reports to you, at every level");
  });

  it("nobody below with anything overdue: nothing (no message)", () => {
    expect(buildTeamSnapshot({ manager: { id: 10, name: "Suresh" }, members: [{ id: 14, name: "Clean", reportsTo: null }], items, now: NOW, baseUrl: BASE })).toBeNull();
    expect(buildTeamSnapshot({ manager: { id: 10, name: "Suresh" }, members: [], items, now: NOW, baseUrl: BASE })).toBeNull();
  });

  it("each person's part is their own report (same keys as their email)", () => {
    const team = buildTeamSnapshot({ manager: { id: 10, name: "Suresh" }, members, items, now: NOW, baseUrl: BASE })!;
    const ravi = team.people.find((person) => person.id === 11)!;
    const own = buildSnapshot({ recipient: { id: 11, name: "Ravi Kumar" }, cc: null, items: items.filter((each) => each.ownerIds.includes(11)), now: NOW, baseUrl: BASE })!;
    expect(ravi.snapshot.sections).toEqual(own.sections);
  });

  it("D-663: direct reports and direct managers are one level only (a skip-level manager gets nothing)", () => {
    const managerOf = new Map<number, number | null>([
      [13, 12],
      [12, 10],
      [11, 10],
      [10, 1],
      [1, null],
      [20, 21],
      [21, 20],
      [30, 30], // their own manager in bad data
    ]);
    expect(directReports(managerOf, 10)).toEqual([11, 12]); // 13 (Meena's report) is skip-level: not in
    expect(directReports(managerOf, 12)).toEqual([13]);
    expect(directReports(managerOf, 1)).toEqual([10]);
    expect(directReports(managerOf, 13)).toEqual([]);
    expect(directReports(managerOf, 30)).toEqual([]);
    expect(directManagers([13], managerOf)).toEqual([12]); // not 10, not 1
    expect(directManagers([11, 13, 20], managerOf)).toEqual([10, 12, 21]);
    expect(directManagers([1, 30], managerOf)).toEqual([]);
  });

  it("managers above everyone with items, every level, a loop cut", () => {
    const managerOf = new Map<number, number | null>([
      [13, 12],
      [12, 10],
      [11, 10],
      [10, 1],
      [1, null],
      [20, 21],
      [21, 20], // a loop in bad data
    ]);
    expect(managersAbove([13], managerOf)).toEqual([1, 10, 12]);
    expect(managersAbove([11, 20], managerOf)).toEqual([1, 10, 21]);
    expect(managersAbove([1], managerOf)).toEqual([]);
  });

  it("the team PDF has the summary and one part per person with items only", async () => {
    const team = buildTeamSnapshot({ manager: { id: 10, name: "Suresh Babu" }, members, items, now: NOW, baseUrl: BASE })!;
    const texts = pdfTexts(await renderTeamPdf(team, null));
    expect(texts).toContain("Team Overdue Report");
    expect(texts).toContain("Dear Suresh,");
    expect(texts).toContain("Summary by employee");
    expect(texts).toContain("Arjun Nair (2)");
    expect(texts.join(" ")).not.toContain("Reports to Meena Iyer"); // D-663: always the recipient, so not shown
    expect(texts.join(" ")).toContain("your direct reports");
    expect(texts.join(" ")).not.toContain("Clean Person");
    expect(texts).toContain("Approvals (1)");
    const whole = pdfTexts(await renderTeamPdf(buildTeamSnapshot({ manager: { id: 10, name: "Suresh Babu" }, members, items, now: NOW, baseUrl: BASE, reach: "WHOLE_TEAM" })!, null));
    expect(whole).toContain("Reports to Meena Iyer");
  });
});

describe("direct WhatsApp messages in the notification hub (D-643)", () => {
  const direct = { templateName: "ars_overdue_report_pdf_v1", language: "en", variables: ["Asha", "4 Dec 2026", "3", "5"], headerDocument: { link: `${BASE}/api/overdue-file/x`, filename: "r.pdf" }, buttonVariables: [SELF_BUTTON] };
  const input: NotifyInput = { eventType: "OVERDUE_REPORT_WHATSAPP", userId: 5, title: "t", message: "m", email: null, whatsappVariables: null, whatsappMessage: direct, inAppRead: true };
  function deps(over: Partial<NotifyDeps> = {}) {
    const deliveries: Parameters<NotifyDeps["createDelivery"]>[0][] = [];
    const value: NotifyDeps = {
      findRecipient: async () => ({ id: 5, name: "Asha", email: "a@example.com", whatsappNumber: "919876543210", active: true }),
      createNotification: vi.fn(async () => 41),
      createDelivery: vi.fn(async (row) => {
        deliveries.push(row);
        return deliveries.length;
      }) as unknown as NotifyDeps["createDelivery"],
      findActiveTemplate: vi.fn(async () => null),
      sendWhatsApp: vi.fn(async () => ({ waMessageId: "no" })),
      sendWhatsAppDirect: vi.fn(async () => ({ waMessageId: "wamid.D" })),
      sendEmail: vi.fn(async () => ({ id: null })),
      markRead: vi.fn(async () => undefined),
      ...over,
    };
    return { value, deliveries };
  }

  it("sends the caller's template (no registry lookup), records SENT, keeps the row read", async () => {
    const { value, deliveries } = deps();
    const summary = await notifyWithDeps(input, value);
    expect(summary).toMatchObject({ recorded: true, notificationId: 41, whatsapp: { status: "SENT" } });
    expect(value.findActiveTemplate).not.toHaveBeenCalled();
    expect(value.sendWhatsAppDirect).toHaveBeenCalledWith("919876543210", direct, "ars-n41");
    expect(value.markRead).toHaveBeenCalledWith(41);
    expect(deliveries).toEqual([expect.objectContaining({ channel: "WHATSAPP", status: "SENT", providerReference: "wamid.D" })]);
  });

  it("Do not disturb holds it, like the email", async () => {
    const { value, deliveries } = deps({ loadDnd: async () => ({ pausedUntil: "2026-12-05T00:00:00Z", quiet: null, daysOff: [] }), now: () => NOW });
    const summary = await notifyWithDeps(input, value);
    expect(summary.whatsapp).toEqual({ status: "SKIPPED", code: "DO_NOT_DISTURB" });
    expect(value.sendWhatsAppDirect).not.toHaveBeenCalled();
    expect(deliveries[0]).toMatchObject({ status: "SKIPPED", failureCode: "DO_NOT_DISTURB" });
  });

  it("no number: SKIPPED NO_WHATSAPP_NUMBER", async () => {
    const { value, deliveries } = deps({ findRecipient: async () => ({ id: 5, name: "A", email: "a@example.com", whatsappNumber: null, active: true }) });
    await notifyWithDeps(input, value);
    expect(deliveries[0]).toMatchObject({ status: "SKIPPED", failureCode: "NO_WHATSAPP_NUMBER" });
  });

  it("a failure stores the whole direct message for the retry runner", async () => {
    const { value, deliveries } = deps({
      sendWhatsAppDirect: async () => {
        throw new Error("network");
      },
    });
    const summary = await notifyWithDeps(input, value);
    expect(summary.whatsapp?.status).toBe("FAILED");
    expect(deliveries[0]?.payload).toEqual({ to: "919876543210", direct, reference: "ars-n41" });
  });

  it("the retry runner sends a stored direct message as it was", async () => {
    const sendWhatsApp = vi.fn(async () => "wamid.R");
    const retry: RetryDeps = {
      lease: async () => [{ id: 8, channel: "WHATSAPP", attemptCount: 1, payload: { to: "919876543210", direct, reference: "ars-n41" } }],
      sendEmail: async () => null,
      sendWhatsApp,
      markSent: async () => undefined,
      markFailed: async () => undefined,
      retryLimit: async () => 3,
    };
    const report = await runDeliveryRetriesWithDeps(retry);
    expect(report.sent).toBe(1);
    expect(sendWhatsApp).toHaveBeenCalledWith(expect.objectContaining({ to: "919876543210", reference: "ars-n41", direct }));
  });

  it("directSendInput flattens the values and carries header and button", () => {
    expect(directSendInput("91 98765 43210", { ...direct, variables: ["A\nB", ""] }, "ref")).toEqual({
      to: "91 98765 43210",
      templateName: "ars_overdue_report_pdf_v1",
      language: "en",
      templateVariables: ["A B", "-"],
      userMessageId: "ref",
      headerDocument: direct.headerDocument,
      buttonVariables: ["users/overdue"],
    });
  });
});
