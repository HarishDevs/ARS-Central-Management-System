import "server-only";
import { listActiveUserOptions } from "@/lib/db/repositories/admin-users.repository";
import type { PersonChoice } from "@/features/ui/PersonSelect";

// v1.128.0: "Name - Employee code" with the department below (owner, v1.52.1).
export async function personChoices(): Promise<PersonChoice[]> {
  return (await listActiveUserOptions()).map((person) => ({ id: person.id, label: `${person.name} - ${person.loginId}`, detail: person.departmentName ?? undefined }));
}

export const opt = <T extends { id: number; name: string }>(rows: readonly T[]) => rows.map((row) => ({ value: String(row.id), label: row.name }));
