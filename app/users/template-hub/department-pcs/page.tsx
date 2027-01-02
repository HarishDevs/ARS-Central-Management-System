import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ListPage, cellLabel } from "@/features/ui/ListPage";
import { Badge, EmptyState } from "@/features/ui/Display";
import { AddPcForm, PcRowEditor } from "@/features/template-hub/PcManager";
import { formatDateTime } from "@/lib/format/date";
import { hubPage } from "@/server/template-hub/context";
import { canManagePcs } from "@/server/template-hub/rules";
import { listPcs, pcChoices } from "@/server/template-hub/pcs";

export const metadata: Metadata = { title: "Department PCs" };
export const dynamic = "force-dynamic";

// v1.131.0 (Template Hub, D-849): the Department PCs (persons in charge) of
// each department and what each may do there. IT (Admins) and the Super Admin.
export default async function DepartmentPcsPage() {
  const { viewer } = await hubPage();
  if (!canManagePcs(viewer)) notFound();
  const [rows, choices] = await Promise.all([listPcs(viewer), pcChoices()]);
  const departmentName = new Map(choices.departments.map((department) => [department.id, department.name]));
  const people = choices.people.map((person) => ({ id: person.id, label: `${person.name} - ${person.login}`, detail: person.departmentId ? departmentName.get(person.departmentId) : undefined }));
  return (
    <ListPage title="Department PCs" description="The people in charge of each department's templates. A Department PC manages only the departments listed for them here, with the permissions ticked; everyone else in a department can view and download its templates." meta={`${(rows ?? []).filter((row) => row.active).length} active`} testId="department-pcs">
      <div className="mb-6">
        <AddPcForm people={people} departments={choices.departments} />
      </div>
      {!rows || rows.length === 0 ? (
        <EmptyState title="No Department PCs yet" body="Add the first one above." />
      ) : (
        <div className="card overflow-x-auto">
          <table className="data-table" data-testid="pc-list">
            <caption className="sr-only">Department PCs</caption>
            <thead>
              <tr>
                <th scope="col">Department</th>
                <th scope="col">Employee</th>
                <th scope="col">Permissions</th>
                <th scope="col">State</th>
                <th scope="col">Last changed</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} data-testid="pc-row" data-user-id={row.userId} data-department-id={row.departmentId}>
                  <td {...cellLabel("Department")}>{row.departmentName}</td>
                  <td data-card-title {...cellLabel("Employee")}>
                    {row.userName} <span className="text-caption text-ink-muted">{row.userLogin}</span>
                    {!row.userActive && <Badge className="ml-1">Inactive user</Badge>}
                  </td>
                  <td {...cellLabel("Permissions")}>
                    <PcRowEditor row={{ ...row, updated: formatDateTime(row.updatedAt) }} />
                  </td>
                  <td {...cellLabel("State")}>{row.active ? <Badge tone="success">Active</Badge> : <Badge>Switched off</Badge>}</td>
                  <td {...cellLabel("Last changed")} className="whitespace-nowrap text-label">
                    {formatDateTime(row.updatedAt)}
                    {row.updatedByName ? <span className="block text-caption text-ink-muted">by {row.updatedByName}</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </ListPage>
  );
}
