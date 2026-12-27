import { describe, expect, it } from "vitest";
import { FinalTracker } from "@/features/voice/finals";

// v1.129.0 (D-804): only final results are inserted, each exactly once.
const final = (transcript: string) => ({ isFinal: true, transcript });
const interim = (transcript: string) => ({ isFinal: false, transcript });

describe("FinalTracker", () => {
  it("returns finals once and interim text separately", () => {
    const tracker = new FinalTracker();
    expect(tracker.take(0, [interim("hel")], 0)).toEqual({ finals: [], interim: "hel" });
    expect(tracker.take(0, [final("hello")], 100)).toEqual({ finals: ["hello"], interim: "" });
    // The browser repeats earlier results in later events.
    expect(tracker.take(0, [final("hello"), interim("wor")], 200)).toEqual({ finals: [], interim: "wor" });
    expect(tracker.take(1, [final("hello"), final("world again")], 3000)).toEqual({ finals: ["world again"], interim: "" });
  });
  it("drops the same final twice in a row within a moment (duplicate event)", () => {
    const tracker = new FinalTracker();
    expect(tracker.take(0, [final("approved")], 0).finals).toEqual(["approved"]);
    expect(tracker.take(1, [final("approved"), final("approved")], 300).finals).toEqual([]);
  });
  it("keeps a repeated word said again later", () => {
    const tracker = new FinalTracker();
    tracker.take(0, [final("yes")], 0);
    expect(tracker.take(1, [final("yes"), final("yes")], 5000).finals).toEqual(["yes"]);
  });
  it("inserts only the new words when Android sends the whole text so far", () => {
    const tracker = new FinalTracker();
    expect(tracker.take(0, [final("please check")], 0).finals).toEqual(["please check"]);
    expect(tracker.take(1, [final("please check"), final("please check the invoice")], 2000).finals).toEqual(["the invoice"]);
  });
  it("starts numbering again after a restart (resume, language change)", () => {
    const tracker = new FinalTracker();
    tracker.take(0, [final("one")], 0);
    tracker.restart();
    expect(tracker.take(0, [final("two")], 5000).finals).toEqual(["two"]);
  });
  it("ignores empty finals and a resultIndex before the start", () => {
    const tracker = new FinalTracker();
    expect(tracker.take(-3, [final("  "), final("ok")], 0).finals).toEqual(["ok"]);
  });
});
