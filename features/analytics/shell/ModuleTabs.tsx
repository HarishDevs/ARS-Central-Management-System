import Link from "next/link";
import type { LucideIcon } from "lucide-react";

// v1.99.0 (D-516) → v1.101.0 (D-532): the tab strip of an Analytics module.
// Each tab is a plain link (a GET navigation), so only the active tab's data
// is loaded (lazy tabs), and Back / Forward move between tabs.
export interface ModuleTab {
  key: string;
  label: string;
  href: string;
  icon?: LucideIcon;
}

export function ModuleTabs({ tabs, active, label, testid, tabTestId }: { tabs: ModuleTab[]; active: string; label: string; testid: string; tabTestId: (key: string) => string }) {
  return (
    <nav aria-label={label} className="mb-5 flex gap-1 overflow-x-auto rounded-lg border border-line bg-surface p-1" data-testid={testid}>
      {tabs.map((item) => {
        const Icon = item.icon;
        const current = item.key === active;
        return (
          <Link
            key={item.key}
            href={item.href}
            aria-current={current ? "page" : undefined}
            className={`inline-flex shrink-0 items-center gap-2 rounded-md px-3 py-2 text-label transition-colors ${current ? "bg-primary-solid font-semibold text-on-solid shadow-sm" : "text-ink-muted hover:bg-surface-muted hover:text-ink"}`}
            data-testid={tabTestId(item.key)}
          >
            {Icon && <Icon aria-hidden="true" className="h-4 w-4" />}
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
