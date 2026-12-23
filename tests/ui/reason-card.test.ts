import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// v1.117.0 (owner's mockup, D-685): every action that asks for a reason uses the
// reason card, with the server's own limit on the counter and the server's
// required / optional rule unchanged.
const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), "utf8");

describe("v1.117 reason card", () => {
  it("the card: badge, title, subtitle, actions on the right; Back and Escape return the focus", () => {
    const card = read("features/ui/ReasonCard.tsx");
    expect(card).toContain("rounded-full");
    expect(card).toContain('data-testid="reason-actions"');
    expect(card).toContain("justify-end");
    expect(card).toContain('event.key !== "Escape"');
    expect(card).toContain("opener.current?.focus()");
    expect(card).toContain("aria-describedby");
    // The plain box has Emoji and the counter of its own limit.
    expect(card).toContain('aria-label="Emoji"');
    expect(card).toContain("{value.length} / {maxLength}");
  });

  it("the editor's reason layout: Undo Redo | B I U | lists | boxed More formatting; Emoji and the counter; Enter is a new line", () => {
    const editor = read("features/ui/rich/TipTapEditor.tsx");
    expect(editor).toContain("{reason && sep}");
    expect(editor).toContain("<MoreMenu items={more} boxed={reason} />");
    expect(editor).toContain('data-testid="rt-counter"');
    expect(editor).toContain("{words} / {maxLength}");
    // Enter only sends with a Send button, which a reason never has.
    expect(editor).toContain('const enterSends = Boolean(send) && variant !== "field"');
    expect(read("styles/globals.css")).toContain('.rt-editor[data-variant="reason"] .ProseMirror p.is-editor-empty:first-child::before { font-style: italic; }');
  });

  it("each action uses the card with the server's limit", () => {
    const uses: [string, string[]][] = [
      ["features/modules/TaskForms.tsx", ['variant="reason"', "maxLength={2000}", '"Why cancel it?"', '"What is blocking it?"', '"Why reopen it?"']],
      ["features/requests/ActionPanel.tsx", ['variant="reason"', "maxLength={2000}", 'titleId="withdraw-title"', 'titleId="reopen-title"', 'titleId="recall-title"', "maxLength={500}"]],
      ["features/tickets/TicketForms.tsx", ['variant="reason"', "maxLength={4000}", "maxLength={2000}"]],
      ["features/meetings/MeetingForms.tsx", ["<ReasonCard", "maxLength={1000}"]],
      ["features/modules/InfoForms.tsx", ["<ReasonCard", "maxLength={500}"]],
    ];
    for (const [file, needles] of uses) {
      const source = read(file);
      expect(source, file).toContain("<ReasonCard");
      for (const needle of needles) expect(source, `${file}: ${needle}`).toContain(needle);
    }
  });

  // v1.119.5 (D-703, owner 23 Dec 2026, Q-043 → optional): a task's Cancel no longer needs a
  // reason. This is a decided behaviour change, not a weakened test: Block and Reopen still do.
  it("keeps the server rules: Block, Reopen need a reason (Cancel optional since v1.119.5); a decision needs one to reject, ask for changes or ask", () => {
    expect(read("server/modules/task-rules.ts")).toContain('return action === "BLOCK" || action === "REOPEN" || action === "REASSIGN";');
    expect(read("server/modules/tasks.ts")).toContain("cleanLongText(input.reason, { maxText: 2000 })");
    expect(read("app/users/actions.ts")).toContain('if (decision !== "APPROVE" && decision !== "HOLD" && !comment)');
    expect(read("server/modules/information.ts")).toContain('if (reason.length > 500) return fail("Use 500 characters or fewer."');
    expect(read("server/tickets/service.ts")).toContain("cleanLongText(input.remarks, { maxText: 4000 })");
    // Cancel is optional (owner, Q-043 → D-703): the card and its box say "(optional)".
    expect(read("features/work/TaskDetail.tsx")).toContain('textLabel="Why cancel it? (optional)"');
    expect(read("features/modules/TaskForms.tsx")).toMatch(/CANCEL: \{[^\n]*Reason \(optional\)/);
  });
});
