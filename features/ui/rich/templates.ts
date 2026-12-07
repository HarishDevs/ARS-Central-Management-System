// v1.114.0 (owner's list: "prebuilt corporate table layouts … as insertable
// templates"). Six tables with a header row and empty rows to fill in. The
// sample words are placeholders only (no real company data).
export interface RichTemplate {
  key: string;
  label: string;
  html: string;
}

const HEAD_BG = "background-color: #e8eefc";
function table(title: string, headers: string[], rows: string[][]): string {
  const head = `<tr>${headers.map((header) => `<th style="${HEAD_BG}"><p>${header}</p></th>`).join("")}</tr>`;
  const body = rows.map((row) => `<tr>${row.map((cell) => `<td><p>${cell}</p></td>`).join("")}</tr>`).join("");
  return `<h4>${title}</h4><table style="width: 100%"><tbody>${head}${body}</tbody></table><p></p>`;
}
const blank = (count: number, columns: number) => Array.from({ length: count }, () => Array.from({ length: columns }, () => ""));

export const RICH_TEMPLATES: RichTemplate[] = [
  {
    key: "meeting",
    label: "Meeting schedule",
    html: table("Meeting schedule", ["Time", "Topic", "Presenter", "Notes"], [["10:00", "Opening and agenda", "Chair", ""], ["10:15", "", "", ""], ["10:45", "", "", ""], ["11:15", "Actions and close", "Chair", ""]]),
  },
  {
    key: "tasks",
    label: "Task assignment",
    html: table("Task assignment", ["#", "Task", "Owner", "Due date", "Status"], [["1", "", "", "", "Not started"], ["2", "", "", "", "Not started"], ["3", "", "", "", "Not started"]]),
  },
  {
    key: "approval",
    label: "Approval details",
    html: table("Approval details", ["Item", "Details"], [["Purpose", ""], ["Amount (₹)", ""], ["Budget head", ""], ["Vendor / party", ""], ["Required by", ""], ["Justification", ""]]),
  },
  {
    key: "ticket",
    label: "Ticket details",
    html: table("Ticket details", ["Field", "Details"], [["Location", ""], ["Asset / system", ""], ["What happened", ""], ["Since when", ""], ["Steps already tried", ""], ["Impact", ""]]),
  },
  {
    key: "performance",
    label: "Monthly performance",
    html: table("Monthly performance", ["Measure", "Target", "Actual", "Variance", "Remarks"], blank(4, 5)),
  },
  {
    key: "pending",
    label: "Pending actions",
    html: table("Pending actions", ["#", "Action", "Responsible", "Target date", "Remarks"], [["1", "", "", "", ""], ["2", "", "", "", ""], ["3", "", "", "", ""]]),
  },
];
