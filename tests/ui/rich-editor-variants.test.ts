import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// v1.116.0 (owner's three mockups, D-683): the editor's three looks keep every
// v1.114 formatting option (the less used ones in the "More formatting" menu),
// and each screen uses the look it was given (DEVELOPMENT-MEMORY D-683 mapping).
const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), "utf8");
const editor = read("features/ui/rich/TipTapEditor.tsx");

describe("v1.116 rich editor variants", () => {
  it("keeps every formatting option of v1.114", () => {
    for (const label of [
      "Undo (Ctrl+Z)", "Redo (Ctrl+Y)", "Bold (Ctrl+B)", "Italic (Ctrl+I)", "Underline (Ctrl+U)", "Bulleted list", "Numbered list",
      "Paragraph style", "Font", "Font size", "Line spacing", "Strikethrough", "Superscript", "Subscript", "Font colour…", "Highlight colour…", "Change case…",
      "Clear formatting", "Format painter", "Align left", "Align centre", "Align right", "Justify", "List style…", "Checklist", "Decrease indent", "Increase indent",
      "Paragraph spacing…", "Quote", "Horizontal line…", "Link…", "Picture", "Table…", "Templates…", "Special characters…", "Emoji", "Insert the date and time",
      "Mention someone", "Paste as plain text", "HTML source…", "Preview…",
    ]) expect(editor, label).toContain(`"${label}`);
  });

  it("has the three looks, a real menu and Enter-to-send only with a Send button", () => {
    expect(editor).toContain('export type RichVariant = "composer" | "field" | "discussion" | "reason"');
    expect(editor).toContain('role="menu"');
    expect(editor).toContain('role="menuitem"');
    expect(editor).toContain('aria-haspopup="menu"');
    expect(editor).toContain('const enterSends = Boolean(send) && variant !== "field"');
    expect(editor).toContain('"Shift-Enter"');
    expect(editor).toContain("Rich text enabled");
    expect(editor).toContain("Enter to send");
  });

  it("maps the screens to their look", () => {
    expect(read("features/requests/Discussion.tsx")).toContain('variant="discussion"');
    const thread = read("features/work/CommentThread.tsx");
    expect(thread.match(/variant="composer"/g)?.length).toBeGreaterThanOrEqual(5);
    for (const file of ["features/work/extras/MessagesTab.tsx", "features/comments/EditableComment.tsx", "features/modules/ActionRemarks.tsx", "features/requests/ActionPanel.tsx", "features/requests/Collaboration.tsx", "features/tickets/TicketForms.tsx", "features/work/StatusComposer.tsx", "features/modules/TaskForms.tsx"]) {
      expect(read(file), file).toContain('variant="composer"');
    }
    // Long-text form fields keep the default look (B).
    for (const file of ["features/requests/DynamicFields.tsx", "features/work/TaskCreator.tsx", "features/meetings/MeetingForms.tsx", "features/modules/InfoForms.tsx"]) {
      expect(read(file), file).not.toContain('variant="composer"');
    }
  });

  it("adds no new package", () => {
    const pkg = JSON.parse(read("package.json")) as { dependencies: Record<string, string> };
    expect(Object.keys(pkg.dependencies).filter((name) => /emoji/i.test(name))).toEqual([]);
  });
});
