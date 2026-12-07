// v1.113.0 (D-655) priority keys and order, shared by Approval Analytics
// (the register's ?priority= filter) and, since v1.115.0, the "Waiting at my
// end" matrix (server/approvals/desk.ts), which replaced the v1.113 pending
// matrix and its daily trend (D-675). Pure.
//
// A request's priority: its form's choice field "priority" (the option picked
// first; server/approvals/priority.ts). A confidential priority the viewer may
// not see is "Hidden"; no priority field or no value is "No priority".

export const PRIORITY_HIDDEN = "__hidden";
export const PRIORITY_NONE = "__none";
export const DEPARTMENT_NONE = "none";
// The owner's four (always shown, highest first), then any other label found.
export const MAIN_PRIORITIES = ["Critical", "Most Important", "Important", "Normal"] as const;
const KNOWN_ORDER = ["Critical", "Most Important", "Important", "High", "Normal", "Low"];

export const priorityKey = (priority: string | null) => (priority === null || priority.trim() === "" ? PRIORITY_NONE : priority);
export const priorityLabel = (key: string) => (key === PRIORITY_NONE ? "No priority" : key === PRIORITY_HIDDEN ? "Hidden" : key);

// Highest first: the known names in the app's order, then others A–Z, then Hidden, then No priority.
export function comparePriority(a: string, b: string): number {
  const rank = (key: string) => (key === PRIORITY_NONE ? 1_000_001 : key === PRIORITY_HIDDEN ? 1_000_000 : KNOWN_ORDER.indexOf(key) >= 0 ? KNOWN_ORDER.indexOf(key) : 1_000);
  return rank(a) - rank(b) || a.localeCompare(b);
}
