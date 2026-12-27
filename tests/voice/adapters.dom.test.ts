// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { contentEditableAdapter, textControlAdapter } from "@/features/voice/adapters";
import { describeField, matchesExclusion, voiceFieldKind } from "@/features/voice/eligibility";

// v1.129.0 (D-806): the input / textarea / contenteditable adapters on real
// DOM elements (jsdom has no execCommand, so the native-setter path runs,
// which is the path for a field that no longer has focus).
describe("text control adapter", () => {
  it("inserts at the captured cursor, fires input, and continues after its own text", () => {
    const input = document.createElement("input");
    document.body.append(input);
    input.value = "Send report today";
    input.setSelectionRange(5, 5);
    const onInput = vi.fn();
    input.addEventListener("input", onInput);
    const adapter = textControlAdapter(input);
    adapter.insert("the");
    adapter.insert("final");
    expect(input.value).toBe("Send the final report today");
    expect(onInput).toHaveBeenCalledTimes(2);
    input.remove();
  });
  it("keeps its place when the person types before it meanwhile", () => {
    const area = document.createElement("textarea");
    document.body.append(area);
    area.value = "abc";
    area.setSelectionRange(3, 3);
    const adapter = textControlAdapter(area);
    area.value = "XX abc";
    adapter.insert("def");
    expect(area.value).toBe("XX abc def");
    area.remove();
  });
  it("respects maxlength", () => {
    const input = document.createElement("input");
    input.maxLength = 10;
    document.body.append(input);
    input.value = "12345";
    input.setSelectionRange(5, 5);
    const outcome = textControlAdapter(input).insert("hello world");
    expect(input.value).toBe("12345 hell");
    expect(outcome.truncated).toBe(true);
    input.remove();
  });
  it("is not alive once removed or disabled", () => {
    const input = document.createElement("input");
    document.body.append(input);
    const adapter = textControlAdapter(input);
    expect(adapter.alive()).toBe(true);
    input.disabled = true;
    expect(adapter.alive()).toBe(false);
    input.disabled = false;
    input.remove();
    expect(adapter.alive()).toBe(false);
  });
});

describe("contenteditable adapter", () => {
  it("appends at the end when the selection is elsewhere, with spacing", () => {
    const box = document.createElement("div");
    box.setAttribute("contenteditable", "true");
    box.textContent = "Rules start";
    document.body.append(box);
    const onInput = vi.fn();
    box.addEventListener("input", onInput);
    const adapter = contentEditableAdapter(box);
    adapter.insert("here");
    expect(box.textContent).toBe("Rules start here");
    expect(onInput).toHaveBeenCalledOnce();
    box.remove();
  });
});

describe("eligibility on real elements", () => {
  it("reads opt-outs and central exclusions", () => {
    const wrap = document.createElement("div");
    wrap.innerHTML = '<input name="remarks"><div data-voice="off"><input name="note"></div><input name="otp"><input type="date" name="when"><textarea id="vendor-code"></textarea>';
    document.body.append(wrap);
    const [remarks, note, otp, when] = Array.from(wrap.querySelectorAll("input"));
    const area = wrap.querySelector("textarea")!;
    const kind = (element: Element, excluded: string[] = []) => {
      const descriptor = describeField(element, excluded, false);
      return descriptor ? voiceFieldKind(descriptor) : null;
    };
    expect(kind(remarks!)).toBe("input");
    expect(kind(remarks!, ["remarks"])).toBeNull();
    expect(kind(note!)).toBeNull();
    expect(kind(otp!)).toBeNull();
    expect(kind(when!)).toBeNull();
    expect(kind(area)).toBe("textarea");
    expect(kind(area, ["#vendor-code"])).toBeNull();
    expect(matchesExclusion(area, ["not a [ valid selector"])).toBe(false);
    wrap.remove();
  });
});
