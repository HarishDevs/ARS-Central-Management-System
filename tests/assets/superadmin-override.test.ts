import { describe, expect, it } from "vitest";
import { ASSET_STATUSES } from "@/server/assets/lifecycle";
import { checkOverrideReason, forcePlan, keepsAllocation } from "@/server/assets/override";
import { assetCalendarEntry } from "@/server/assets/calendar";

// v1.128.0: the pure parts of Super Admin → Control → IT Assets and of the
// IT Assets calendar source.
describe("Super Admin asset override", () => {
  it("needs a reason of 10 to 500 characters (trimmed)", () => {
    expect(checkOverrideReason("   too short ")).toMatchObject({ ok: false });
    expect(checkOverrideReason("x".repeat(501))).toMatchObject({ ok: false });
    expect(checkOverrideReason("  Found in the store  ")).toEqual({ ok: true, reason: "Found in the store" });
  });

  it("refuses the same status and ALLOCATED without a holder", () => {
    expect(forcePlan("AVAILABLE", "AVAILABLE", false)).toHaveProperty("error");
    expect(forcePlan("AVAILABLE", "ALLOCATED", false)).toHaveProperty("error");
    expect(forcePlan("UNDER_REPAIR", "ALLOCATED", true)).toMatchObject({ closeAllocation: false });
  });

  it("closes the holder's allocation for every status except ALLOCATED and UNDER_REPAIR", () => {
    for (const to of ASSET_STATUSES) {
      if (to === "ALLOCATED") continue;
      const plan = forcePlan("ALLOCATED", to, true);
      if ("error" in plan) continue;
      expect(plan.closeAllocation, to).toBe(!keepsAllocation(to));
    }
    expect(forcePlan("ALLOCATED", "UNDER_REPAIR", true)).toMatchObject({ closeAllocation: false });
    expect(forcePlan("ALLOCATED", "UNDER_INSPECTION", true)).toMatchObject({ closeAllocation: true });
    expect(forcePlan("AVAILABLE", "MISSING", false)).toMatchObject({ closeAllocation: false });
  });

  it("sets retired / disposed dates on the way out of service and clears them on the way back", () => {
    expect(forcePlan("AVAILABLE", "RETIRED", false)).toMatchObject({ setRetiredAt: true, setDisposedAt: false, clearOutDates: false });
    expect(forcePlan("RETIRED", "DISPOSED", false)).toMatchObject({ setRetiredAt: true, setDisposedAt: true, clearOutDates: false });
    expect(forcePlan("DISPOSED", "AVAILABLE", false)).toMatchObject({ setRetiredAt: false, setDisposedAt: false, clearOutDates: true });
    expect(forcePlan("DISPOSED", "RETIRED", false)).toMatchObject({ clearOutDates: false });
  });
});

describe("IT Assets calendar entries", () => {
  it("links each date to its IT Assets page", () => {
    expect(assetCalendarEntry("RETURN", { id: 7, day: "2031-05-20", ref: "ARS-LAP-00001", name: "ThinkPad", targetId: 3 })).toEqual({
      key: "ASSET_RETURN:7",
      type: "RETURN",
      day: "2031-05-20",
      ref: "ARS-LAP-00001",
      title: "Return due: ThinkPad",
      href: "/users/it-assets/3",
    });
    expect(assetCalendarEntry("WARRANTY", { id: 3, day: "2031-05-15", ref: null, name: "ThinkPad" }).href).toBe("/users/it-assets/3");
    expect(assetCalendarEntry("CONTRACT", { id: 4, day: "2031-05-15", ref: "AMC-1", name: "AMC, Vendor" }).href).toBe("/users/it-assets/contracts/4");
    expect(assetCalendarEntry("LICENCE", { id: 5, day: "2031-05-15", ref: "LIC-1", name: "Office" }).href).toBe("/users/it-assets/licences/5");
    expect(assetCalendarEntry("MAINTENANCE", { id: 6, day: "2031-05-15", ref: "MNT-1", name: "x" }).href).toBe("/users/it-assets/maintenance/6");
    expect(assetCalendarEntry("AUDIT", { id: 8, day: "2031-05-15", ref: "AUD-1", name: "x" }).title).toBe("Audit due: x");
    expect(assetCalendarEntry("AUDIT", { id: 8, day: "2031-05-15", ref: "AUD-1", name: "y".repeat(300) }).title.length).toBe(200);
  });
});
