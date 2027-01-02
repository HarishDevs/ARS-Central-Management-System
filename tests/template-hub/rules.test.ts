import { describe, expect, it } from "vitest";
import { can, canManagePcs, canPermanentlyDelete, checkDetails, departmentsFor, hubRole, uploadDepartment, viewableDepartments, type HubAction, type HubSubject } from "@/server/template-hub/rules";
import { filterHref, parseFilter } from "@/server/template-hub/filters";

// v1.131.0 (Template Hub, D-841, D-842): the permission matrix of the four roles.
const HR = 10;
const FIN = 20;
const OPS = 30;
const superAdmin: HubSubject = { id: 1, roles: ["USER", "SUPER_ADMIN"], departmentId: OPS, grants: [] };
const admin: HubSubject = { id: 2, roles: ["USER", "IT_ADMIN"], departmentId: OPS, grants: [] };
const pc: HubSubject = { id: 3, roles: ["USER"], departmentId: HR, grants: [{ departmentId: HR, canUpload: true, canReplace: true, canDelete: true, canRestore: false }, { departmentId: FIN, canUpload: false, canReplace: true, canDelete: false, canRestore: true }] };
const employee: HubSubject = { id: 4, roles: ["USER"], departmentId: HR, grants: [] };
const homeless: HubSubject = { id: 5, roles: ["USER"], departmentId: null, grants: [] };
const ACTIONS: HubAction[] = ["view", "upload", "edit", "replace", "delete", "restore", "activity", "bin"];
const row = (subject: HubSubject, department: number) => Object.fromEntries(ACTIONS.map((action) => [action, can(subject, action, department)]));

describe("roles", () => {
  it("names the role", () => {
    expect([superAdmin, admin, pc, employee].map(hubRole)).toEqual(["SUPER_ADMIN", "ADMIN", "PC", "EMPLOYEE"]);
  });
  it("Super Admin and Admin: everything in every department; permanent delete the Super Admin only", () => {
    for (const subject of [superAdmin, admin]) for (const department of [HR, FIN, OPS, 99]) expect(Object.values(row(subject, department)).every(Boolean)).toBe(true);
    expect(canPermanentlyDelete(superAdmin)).toBe(true);
    expect(canPermanentlyDelete(admin)).toBe(false);
    expect(canPermanentlyDelete(pc)).toBe(false);
    expect(canManagePcs(superAdmin) && canManagePcs(admin)).toBe(true);
    expect(canManagePcs(pc) || canManagePcs(employee)).toBe(false);
    expect(viewableDepartments(admin)).toBeNull();
  });
  it("Department PC: each action by its own flag, only in their departments", () => {
    expect(row(pc, HR)).toEqual({ view: true, upload: true, edit: true, replace: true, delete: true, restore: false, activity: true, bin: true });
    expect(row(pc, FIN)).toEqual({ view: true, upload: false, edit: true, replace: true, delete: false, restore: true, activity: true, bin: true });
    expect(Object.values(row(pc, OPS)).some(Boolean)).toBe(false);
    expect(departmentsFor(pc, "upload")).toEqual([HR]);
    expect(departmentsFor(pc, "restore")).toEqual([FIN]);
    expect(viewableDepartments(pc)).toEqual([HR, FIN]);
  });
  it("a PC's department is never taken on trust from the request", () => {
    expect(uploadDepartment(pc, HR)).toBe(HR);
    expect(uploadDepartment(pc, FIN)).toBeNull();
    expect(uploadDepartment(pc, OPS)).toBeNull();
    expect(uploadDepartment(employee, HR)).toBeNull();
  });
  it("Employee: views their own department only, nothing else", () => {
    expect(row(employee, HR)).toEqual({ view: true, upload: false, edit: false, replace: false, delete: false, restore: false, activity: false, bin: false });
    expect(Object.values(row(employee, FIN)).some(Boolean)).toBe(false);
    expect(departmentsFor(employee, "activity")).toEqual([]);
    expect(viewableDepartments(homeless)).toEqual([]);
  });
  it("refuses nonsense department ids", () => {
    expect(can(admin, "view", 0)).toBe(false);
    expect(can(admin, "view", Number.NaN)).toBe(false);
    expect(can(employee, "view", -HR)).toBe(false);
  });
});

describe("details", () => {
  it("trims, requires a name and bounds the lengths", () => {
    expect(checkDetails({ name: "  Leave\u0000 form  ", description: " ", category: " Forms " })).toEqual({ ok: true, name: "Leave form", description: null, category: "Forms" });
    expect(checkDetails({ name: " " })).toMatchObject({ ok: false, field: "name" });
    expect(checkDetails({ name: "x".repeat(151) })).toMatchObject({ ok: false, field: "name" });
    expect(checkDetails({ name: "x", description: "d".repeat(1001) })).toMatchObject({ ok: false, field: "description" });
    expect(checkDetails({ name: "x", category: "c".repeat(81) })).toMatchObject({ ok: false, field: "category" });
  });
});

describe("list filters", () => {
  it("reads known values and ignores others", () => {
    expect(parseFilter({ q: "  leave ", type: "word", category: "Forms", recent: "1", sort: "name_desc", page: "3", department: "12" })).toEqual({ q: "leave", type: "word", category: "Forms", recent: true, sort: "name_desc", page: 3, departmentId: 12 });
    expect(parseFilter(new URLSearchParams("type=exe&sort=drop&page=-4&department=1;DROP"))).toEqual({ q: null, type: null, category: null, recent: false, sort: "updated", page: 1, departmentId: null });
  });
  it("builds addresses, resetting the page", () => {
    const filter = parseFilter({ q: "a b", page: "4", sort: "name" });
    expect(filterHref("/x", filter, { type: "pdf" })).toBe("/x?q=a+b&type=pdf&sort=name");
    expect(filterHref("/x", filter, { page: 2 })).toBe("/x?q=a+b&sort=name&page=2");
    expect(filterHref("/x", parseFilter({}), {})).toBe("/x");
  });
});
