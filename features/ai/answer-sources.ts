// v1.119.0 (D-697): the "Sources: Approvals, Tasks, Tickets" line under a Pico
// Bot answer, from what the answer actually read (its evidence), in a fixed
// order. Older answers (before v1.119.0) are named from the tool they used.
// Pure (the panel, the page and the tests use it).
const ORDER = ["Approvals", "Tasks", "Projects", "Tickets", "Meetings", "Information", "Inbox", "Calendar", "Overdue items", "Collaborating", "Analytics", "Salesforce"];
const OLD_TOOLS: Record<string, string> = {
  approvals_waiting_for_me: "Approvals",
  my_requests_summary: "Approvals",
  my_tasks_summary: "Tasks",
  my_information_summary: "Information",
};

export function answerSources(evidence: readonly { tool?: string; modules?: readonly string[] }[]): string[] {
  const found = new Set<string>();
  for (const item of evidence) {
    const modules = item.modules?.length ? item.modules : item.tool?.startsWith("salesforce_") ? ["Salesforce"] : item.tool && OLD_TOOLS[item.tool] ? [OLD_TOOLS[item.tool]!] : [];
    for (const name of modules) found.add(name);
  }
  return [...found].sort((a, b) => (ORDER.indexOf(a) === -1 ? 99 : ORDER.indexOf(a)) - (ORDER.indexOf(b) === -1 ? 99 : ORDER.indexOf(b)));
}

// Every in-app link of an answer's evidence (for record numbers in the text), first one per label.
export function answerLinks(evidence: readonly { links?: readonly { label: string; href: string }[] }[]): { label: string; href: string }[] {
  const seen = new Set<string>();
  const out: { label: string; href: string }[] = [];
  for (const item of evidence) for (const link of item.links ?? []) if (!seen.has(link.label)) {
    seen.add(link.label);
    out.push(link);
  }
  return out;
}
