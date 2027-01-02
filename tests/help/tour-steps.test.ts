import { describe, expect, it } from "vitest";
import { TOUR_STEPS, tourStepsFor } from "@/features/help/tour-steps";

// v1.14.0 (D-167): the onboarding tour's steps.
describe("onboarding tour steps", () => {
  it("covers approvals, tasks and the calendar, from welcome to finish", () => {
    const ids = TOUR_STEPS.map((step) => step.id);
    expect(ids[0]).toBe("welcome");
    expect(ids.at(-1)).toBe("finish");
    for (const id of ["overview", "inbox", "create", "new-request", "custom", "queue", "my-requests", "tasks", "new-task", "projects", "calendar", "google-calendar", "notifications", "search", "profile", "out-of-office", "meetings"]) expect(ids).toContain(id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const section of ["Approvals", "Tasks", "Calendar"]) expect(TOUR_STEPS.some((step) => step.section === section)).toBe(true);
  });

  it("the AI Assistant step names the All modules chat (v1.119.0, D-694)", () => {
    const step = TOUR_STEPS.find((item) => item.id === "ai")!;
    expect(step.path).toBe("/users/ai/assistant");
    expect(step.points.join(" ")).toMatch(/starts on All modules/);
    expect(step.points.join(" ")).toMatch(/Sources line/);
  });

  it("the Analytics step names the module group, My team (all levels), Saved views and Export (v1.101.0, D-538)", () => {
    const step = TOUR_STEPS.find((item) => item.id === "analytics")!;
    expect(step.path).toBe("/users/analytics/executive");
    // v1.102.0 (D-544, D-547): the step mentions the Approvals and Tasks tabs and their registers.
    expect(step.points.join(" ")).toMatch(/Approvals has five tabs and Tasks four/);
    // v1.103.0 (D-558, D-562): and the Information and Meetings tabs.
    expect(step.points.join(" ")).toMatch(/Information and Meetings have four tabs each/);
    // v1.104.0 (D-569, D-572, D-574): and Executive Intelligence (attention, trends, layout).
    expect(step.points.join(" ")).toMatch(/Executive Intelligence shows every module side by side/);
    expect(step.points.join(" ")).toMatch(/needs management attention/);
    // v1.105.0 (D-578, D-582): and People & Departments, SLA & Compliance.
    expect(step.points.join(" ")).toMatch(/never one productivity score/);
    expect(step.points.join(" ")).toMatch(/SLA & Compliance measures approval steps \(working hours\)/);
    // v1.106.0 (D-600, D-604): and Trends & Forecasts and Data Quality.
    expect(step.points.join(" ")).toMatch(/Trends & Forecasts shows 12, 24 or 36 months/);
    expect(step.points.join(" ")).toMatch(/Data Quality issues/);
    // v1.107.0 (D-610, D-615): and Admin Intelligence & AI Analytics for the IT team.
    expect(step.points.join(" ")).toMatch(/Admin → Insights works the same way/);
    expect(step.points.join(" ")).toMatch(/AI figures stay on their own tab/);
    // v1.108.0 (D-620): and the Report Centre.
    expect(step.points.join(" ")).toMatch(/Report Centre \(last in the group\) generates any report with the columns you choose/);
    // v1.109.0 (D-633): and the Export menu's Report Centre link.
    expect(step.points.join(" ")).toMatch(/Export menu opens it with the page's filters for up to 50,000 rows/);
    const text = `${step.intro} ${step.points.join(" ")}`;
    for (const words of ["Executive", "Tickets", "People & Departments", "Apply", "Reset", "every level", "own records", "Saved views", "Export"]) expect(text).toContain(words);
    // Hidden with the Analytics page.
    expect(tourStepsFor((path) => !path.startsWith("/users/analytics")).map((item) => item.id)).not.toContain("analytics");
  });

  it("v1.115.0: Waiting at my end (D-675; replaced the v1.113 pending matrix) and sent back in the overdue report (D-661)", () => {
    expect(TOUR_STEPS.find((step) => step.id === "queue")!.points.join(" ")).toMatch(/waits at your end: Pending, Hold and Changes requested, by department and priority, and by due date; every number opens those requests/);
    expect(TOUR_STEPS.find((step) => step.id === "my-requests")!.points.join(" ")).toMatch(/2 working days of being sent back.*Sent Back for Changes/);
  });

  it("v1.129.0: the profile step names voice dictation (D-800, D-809)", () => {
    expect(TOUR_STEPS.find((step) => step.id === "profile")!.points.join(" ")).toMatch(/microphone \(or Ctrl\+Shift\+Space\).*language/);
  });

  it("v1.132.0: restart or resume after a resubmit, and the review cycle (D-861, D-864)", () => {
    expect(TOUR_STEPS.find((step) => step.id === "my-requests")!.points.join(" ")).toMatch(/restarts from the first approver or resumes from the approver who asked.*Review cycle card/);
  });

  it("v1.127.0: the respond-by and the requester's Make changes task (D-765, D-766)", () => {
    expect(TOUR_STEPS.find((step) => step.id === "queue")!.points.join(" ")).toMatch(/Respond by date and time .*Make changes task/);
    expect(TOUR_STEPS.find((step) => step.id === "my-requests")!.points.join(" ")).toMatch(/Make changes task in My Tasks.*Resubmit for approval.*closes by itself/);
  });

  it("the Task Summary step names the range, My sections, Customise and the CSV (v1.76.0, D-401)", () => {
    const text = TOUR_STEPS.find((step) => step.id === "tasks")!.points.join(" ");
    for (const words of ["All my open tasks", "My sections", "Customise", "CSV"]) expect(text).toContain(words);
  });

  it("the Task Summary step names the Dashboard, Files and Notes tabs and Request access (v1.78.0, D-405)", () => {
    const text = TOUR_STEPS.find((step) => step.id === "tasks")!.points.join(" ");
    for (const words of ["Dashboard", "Files", "Notes", "private", "Request access", "Grant"]) expect(text).toContain(words);
  });
  it("the Task Summary step names Share, read-only and Customise › Fields (v1.77.0, D-404)", () => {
    const text = TOUR_STEPS.find((step) => step.id === "tasks")!.points.join(" ");
    for (const words of ["Share", "read-only", "Customise › Fields", "Board and Calendar"]) expect(text).toContain(words);
  });

  it("the Waiting for me step says long text formats like an email (v1.114.0)", () => {
    const text = TOUR_STEPS.find((step) => step.id === "queue")!.points.join(" ");
    for (const words of ["format like an email", "tables", "pictures", "WhatsApp gets the words only"]) expect(text).toContain(words);
  });

  it("the Waiting for me step says Enter sends and More formatting holds the rest (v1.116.0, D-683)", () => {
    const text = TOUR_STEPS.find((step) => step.id === "queue")!.points.join(" ");
    for (const words of ["Enter sends", "Shift+Enter", "More formatting"]) expect(text).toContain(words);
  });

  it("Dealer 360 is gone from the tour; the Projects step names Salesforce rules (v1.130.0, D-820, D-822)", () => {
    expect(TOUR_STEPS.map((item) => item.id)).not.toContain("dealer-360");
    expect(TOUR_STEPS.some((item) => item.path?.includes("dealer-360"))).toBe(false);
    expect(JSON.stringify(TOUR_STEPS)).not.toContain("Dealer 360");
    const text = TOUR_STEPS.flatMap((item) => item.points).join(" ");
    for (const words of ["A Salesforce record matches conditions", "one task per matching record", "read-only", "Open in Salesforce"]) expect(text).toContain(words);
  });

  it("every step says something, and every page it opens is in the user space", () => {
    for (const step of TOUR_STEPS) {
      expect(step.title.length).toBeGreaterThan(3);
      expect(step.intro.length).toBeGreaterThan(10);
      expect(step.points.length).toBeGreaterThan(0);
      if (step.path) expect(step.path).toMatch(/^\/users(\/|$)/);
    }
  });

  it("leaves out steps whose page is hidden from the person", () => {
    // D-249: Tasks & projects live under /users/work.
    const steps = tourStepsFor((path) => !path.startsWith("/users/work"));
    expect(steps.map((step) => step.id)).not.toContain("tasks");
    expect(steps.map((step) => step.id)).not.toContain("new-task");
    expect(steps.map((step) => step.id)).not.toContain("projects");
    expect(steps.map((step) => step.id)).toContain("notifications"); // no page of its own
    expect(tourStepsFor(() => true)).toHaveLength(TOUR_STEPS.length);
  });

  it("the Projects step mentions Starred projects and Undo (v1.62.0, D-368)", () => {
    const points = TOUR_STEPS.find((step) => step.id === "projects")?.points.join(" ") ?? "";
    expect(points).toContain("Starred");
    expect(points).toContain("Undo");
    // v1.72.0 (D-387): the dropdown menus and the Customize panel.
    expect(points).toContain("dropdown menu");
    expect(points).toContain("Customize");
  });

  it("the new-task step mentions Create and add another, follow-ups and duplicates (v1.73.0, D-396)", () => {
    const points = TOUR_STEPS.find((step) => step.id === "new-task")?.points.join(" ") ?? "";
    expect(points).toContain("Create and add another");
    expect(points).toContain("follow-up");
    expect(points).toContain("duplicate");
  });

  it("the Projects step mentions custom fields and Add field (v1.64.0, D-371)", () => {
    const points = TOUR_STEPS.find((step) => step.id === "projects")?.points.join(" ") ?? "";
    expect(points).toContain("Add field");
    expect(points).toContain("custom fields");
  });

  it("the Projects step mentions the Gantt and dependencies (v1.65.0, D-373)", () => {
    const points = TOUR_STEPS.find((step) => step.id === "projects")?.points.join(" ") ?? "";
    expect(points).toContain("Gantt");
    expect(points).toContain("Blocked by");
  });

  it("the Projects step mentions From and To dates and the critical path (v1.74.0, D-398)", () => {
    const points = TOUR_STEPS.find((step) => step.id === "projects")?.points.join(" ") ?? "";
    expect(points).toContain("From and To");
    expect(points).toContain("Show critical path");
  });

  it("the Projects step mentions project forms (v1.66.0, D-374)", () => {
    const points = TOUR_STEPS.find((step) => step.id === "projects")?.points.join(" ") ?? "";
    expect(points).toContain("Add a form");
    expect(points).toContain("QR code");
  });

  it("the Projects step mentions the Dashboard and Workload tabs (v1.67.0, D-375)", () => {
    const points = TOUR_STEPS.find((step) => step.id === "projects")?.points.join(" ") ?? "";
    expect(points).toContain("Dashboard");
    expect(points).toContain("Workload");
    expect(points).toContain("View as table");
  });

  it("the Projects step mentions automations and the run log (v1.68.0, D-380)", () => {
    const points = TOUR_STEPS.find((step) => step.id === "projects")?.points.join(" ") ?? "";
    expect(points).toContain("automations");
    expect(points).toContain("Run log");
  });

  it("the Projects step mentions portfolios and that they open no project (v1.69.0, D-382)", () => {
    const points = TOUR_STEPS.find((step) => step.id === "projects")?.points.join(" ") ?? "";
    expect(points).toContain("Portfolios");
    expect(points).toContain("only ever see the projects you already have access to");
  });

  it("the Projects step mentions templates, Duplicate, import and the calendar feed (v1.70.0, D-383)", () => {
    const points = TOUR_STEPS.find((step) => step.id === "projects")?.points.join(" ") ?? "";
    expect(points).toContain("Project templates");
    expect(points).toContain("Duplicate");
    expect(points).toContain("import tasks from Excel or CSV");
    expect(points).toContain("Calendar feed");
  });

  it("the Projects step mentions the Files, Messages and Page tabs and time on tasks (v1.71.0, D-384)", () => {
    const points = TOUR_STEPS.find((step) => step.id === "projects")?.points.join(" ") ?? "";
    expect(points).toContain("Files tab");
    expect(points).toContain("Messages tab");
    expect(points).toContain("Page tab");
    expect(points).toContain("Time section");
  });

  it("Home mentions Customise and the private notepad, and My Tasks its own tabs (v1.63.0, D-369)", () => {
    const home = TOUR_STEPS.find((step) => step.id === "overview")?.points.join(" ") ?? "";
    expect(home).toContain("Customise");
    expect(home).toContain("Private notepad");
    expect(TOUR_STEPS.find((step) => step.id === "tasks")?.points.join(" ")).toContain("Save view");
  });

  it("My requests mentions Archived and the Super Admin's changes and requests raised on your behalf (v1.94.0, D-456..D-458)", () => {
    const step = TOUR_STEPS.find((item) => item.id === "my-requests");
    expect(step?.intro).toContain("Archived");
    const points = step?.points.join(" ") ?? "";
    expect(points).toContain("Changed by Super Admin");
    expect(points).toContain("Created by Super Admin on behalf of");
  });

  it("Waiting for me mentions that approvers add and remove collaborators (v1.96.0, D-481)", () => {
    const points = TOUR_STEPS.find((item) => item.id === "queue")?.points.join(" ") ?? "";
    expect(points).toContain("add and remove collaborators");
    expect(points).toContain("never changes who approves");
  });

  it("the new-task step mentions subtasks by the assignee and Delegate (v1.97.0, D-491..D-493)", () => {
    const points = TOUR_STEPS.find((step) => step.id === "new-task")?.points.join(" ") ?? "";
    for (const words of ["Add subtask", "Delegate", "one subtask each", "hand it over", "collaborator"]) expect(points).toContain(words);
  });

  it("the analytics step names Ticket Analytics → Time Analysis (v1.112.0, D-649)", () => {
    const points = TOUR_STEPS.find((item) => item.id === "analytics")?.points.join(" ") ?? "";
    for (const words of ["Time Analysis", "calendar and working hours", "pending tickets by age"]) expect(points).toContain(words);
  });

  it("v1.128.0: the IT Assets step (My assets, acknowledge, report a problem, scan; D-772..D-790)", () => {
    const step = TOUR_STEPS.find((item) => item.id === "it-assets")!;
    expect(step.path).toBe("/users/it-assets/mine");
    expect(step.section).toBe("Everyday");
    const text = `${step.intro} ${step.points.join(" ")}`;
    for (const words of ["Asset ID", "QR code", "Acknowledge receipt", "digital receipt", "handover PDF", "Report a problem", "Scan a QR code", "the picture stays on your phone", "My team's assets", "every level"]) expect(text).toContain(words);
    // After the calendar steps (Dealer 360's step left in v1.130.0), before the finish.
    const ids = TOUR_STEPS.map((item) => item.id);
    expect(ids.indexOf("it-assets")).toBeGreaterThan(ids.indexOf("google-calendar"));
    expect(ids.indexOf("it-assets")).toBeLessThan(ids.indexOf("finish"));
    // Left out when the page is hidden (the shell also leaves it out while the IT Assets switch is off for the person).
    expect(tourStepsFor((path) => !path.startsWith("/users/it-assets")).map((item) => item.id)).not.toContain("it-assets");
    expect(tourStepsFor(() => true).map((item) => item.id)).toContain("it-assets");
  });

  it("v1.131.0: the Template Hub step (department templates, preview, download, PCs; D-840..D-851)", () => {
    const step = TOUR_STEPS.find((item) => item.id === "template-hub")!;
    expect(step.path).toBe("/users/template-hub");
    expect(step.section).toBe("Everyday");
    const text = `${step.intro} ${step.points.join(" ")}`;
    for (const words of ["Word and PDF", "My Department", "Preview a PDF", "Download the original file", "Department PCs", "Recycle Bin", "30 days"]) expect(text).toContain(words);
    const ids = TOUR_STEPS.map((item) => item.id);
    expect(ids.indexOf("template-hub")).toBe(ids.indexOf("it-assets") + 1);
    expect(ids.indexOf("template-hub")).toBeLessThan(ids.indexOf("finish"));
    // Left out when the page is hidden (the shell also leaves it out while the Template Hub switch is off for the person).
    expect(tourStepsFor((path) => !path.startsWith("/users/template-hub")).map((item) => item.id)).not.toContain("template-hub");
    expect(tourStepsFor(() => true).map((item) => item.id)).toContain("template-hub");
  });

  it("the out-of-office step says only approvers name someone (v1.111.0, D-648)", () => {
    const step = TOUR_STEPS.find((item) => item.id === "out-of-office");
    expect(step?.intro).toContain("approvers also name someone");
    expect(step?.points.join(" ")).toContain("Not an approver? Just choose the dates");
  });
});
