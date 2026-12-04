import Link from "next/link";
import { Badge, type Tone } from "@/features/ui/Display";
import type { Cell, OverdueSnapshot } from "@/server/reports/overdue/model";

// v1.100.0 (D-529, D-531): the daily overdue report in the app, drawn from the
// same snapshot as the email and the PDF (same parts, tables, counts and
// order), with the app's own tables and badges (light and dark), so there is
// no frame and no injected HTML. Server component.
const CELL_TONE: Record<NonNullable<Cell["tone"]>, Tone> = {
  red: "danger",
  amber: "warning",
  grey: "neutral",
  blue: "info",
};

function CellView({ cell }: { cell: Cell }) {
  if (cell.kind === "overdue" || cell.kind === "priority")
    return (
      <Badge
        tone={
          CELL_TONE[cell.tone ?? (cell.kind === "overdue" ? "red" : "grey")]
        }
      >
        {cell.text}
      </Badge>
    );
  if (cell.kind === "id")
    return <span className="font-medium">{cell.text}</span>;
  return <>{cell.text}</>;
}

// v1.110.0 (D-641): `sectionsOnly` draws only the module sections (an
// employee's part of the team view); `idPrefix` keeps the headings' ids unique;
// `titleOf` renames a section ("My Approvals" is "Approvals" in a team view).
export function OverdueReportView({
  snapshot,
  sectionsOnly = false,
  idPrefix = "overdue",
  titleOf,
  headingLevel = 2,
}: {
  snapshot: OverdueSnapshot;
  sectionsOnly?: boolean;
  idPrefix?: string;
  titleOf?: (
    module: OverdueSnapshot["sections"][number]["module"],
    title: string,
  ) => string;
  headingLevel?: 2 | 3;
}) {
  const Heading = headingLevel === 3 ? "h3" : "h2";
  const Sub = headingLevel === 3 ? "h4" : "h3";
  return (
    <div
      className="space-y-6"
      data-testid={sectionsOnly ? "overdue-person-sections" : "overdue-report"}
    >
      {sectionsOnly ? null : (
        <section className="card px-5 py-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="font-semibold">
              Dear{" "}
              {snapshot.recipient.name.split(" ")[0] ?? snapshot.recipient.name}
              ,
            </p>
            <p className="text-label text-ink-muted">
              {snapshot.generatedLabel}
            </p>
          </div>
          <p className="mt-1 text-label">{snapshot.intro}</p>
          {snapshot.ccLine ? (
            <p className="mt-1 text-label text-ink-muted">{snapshot.ccLine}</p>
          ) : null}
          <ul
            className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5"
            aria-label="Overdue items by module"
          >
            {snapshot.tiles.map((tile) => (
              <li
                key={tile.module}
                className="rounded-lg border border-line bg-surface-muted px-3 py-3 text-center"
              >
                <span className="block text-2xl font-bold">
                  {String(tile.count).padStart(2, "0")}
                </span>
                <span className="block text-label">{tile.label}</span>
                {tile.sub ? (
                  <span className="block text-label text-ink-muted">
                    {tile.sub}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      )}
      {snapshot.sections.map((section) => (
        <section
          key={section.module}
          className="space-y-3"
          data-module={section.module}
          aria-labelledby={`${idPrefix}-${section.module}`}
        >
          <Heading
            id={`${idPrefix}-${section.module}`}
            className={
              headingLevel === 3
                ? "text-base font-semibold"
                : "text-lg font-semibold"
            }
          >
            {String(section.number).padStart(2, "0")}.{" "}
            {titleOf ? titleOf(section.module, section.title) : section.title} (
            {section.count})
          </Heading>
          {section.tables.map((table) => (
            <div
              key={`${section.module}:${table.heading ?? ""}`}
              className="card overflow-x-auto"
            >
              {table.heading ? (
                <Sub className="border-b border-line px-4 py-2 text-label font-semibold">
                  {table.heading} ({table.count})
                </Sub>
              ) : null}
              <table className="data-table">
                <thead>
                  <tr>
                    {table.columns.map((column) => (
                      <th key={column} scope="col">
                        {column}
                      </th>
                    ))}
                    <th scope="col">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {table.rows.map((row) => (
                    <tr key={row.key} data-key={row.key}>
                      {row.cells.map((cell, index) => (
                        <td key={index}>
                          <CellView cell={cell} />
                        </td>
                      ))}
                      <td>
                        <Link
                          className="btn-secondary btn-compact"
                          href={new URL(row.url).pathname}
                          aria-label={`Open ${row.cells[0]?.text ?? "the record"}`}
                        >
                          Open
                        </Link>
                      </td>
                    </tr>
                  ))}
                  {table.more > 0 ? (
                    <tr>
                      <td
                        colSpan={table.columns.length + 1}
                        className="text-label text-ink-muted"
                      >
                        +{table.more} more, open ARS CMS to see them all.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          ))}
        </section>
      ))}
      {sectionsOnly ? null : (
        <p className="rounded-lg border border-line bg-surface-muted px-4 py-3 text-label">
          <strong>Required action:</strong> {snapshot.requiredAction}
        </p>
      )}
    </div>
  );
}
