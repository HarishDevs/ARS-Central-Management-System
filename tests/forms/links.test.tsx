import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { linkView, safeHref } from "@/server/forms/links";
import { FieldLink } from "@/features/ui/FieldLink";

// v1.113.0 (D-659): Link (URL) fields open as links, safely.
describe("safeHref", () => {
  it("allows http and https only", () => {
    expect(safeHref("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(safeHref("  http://example.com  ")).toBe("http://example.com/");
    expect(safeHref("HTTPS://Example.com/x")).toBe("https://example.com/x");
  });
  it("keeps javascript:, data:, vbscript:, file:, relative and bare values inert", () => {
    for (const value of ["javascript:alert(1)", "JavaScript:alert(1)", " javascript:alert(1)", "java\tscript:alert(1)", "java\nscript:alert(1)", "data:text/html,<b>x</b>", "vbscript:msgbox(1)", "file:///etc/passwd", "/users/requests/1", "example.com", "www.example.com", "https://", "", "   "]) expect(safeHref(value)).toBeNull();
    expect(safeHref(null)).toBeNull();
    expect(safeHref(42)).toBeNull();
    expect(safeHref(`https://example.com/${"a".repeat(2100)}`)).toBeNull();
  });
  it("mailto only when the field allows it", () => {
    expect(safeHref("mailto:someone@example.com")).toBeNull();
    expect(safeHref("mailto:someone@example.com", { mailto: true })).toBe("mailto:someone@example.com");
    expect(safeHref("mailto:not-an-address", { mailto: true })).toBeNull();
  });
  it("linkView: link, text or empty", () => {
    expect(linkView("https://example.com")).toEqual({ kind: "link", href: "https://example.com/", text: "https://example.com" });
    expect(linkView("javascript:alert(1)")).toEqual({ kind: "text", text: "javascript:alert(1)" });
    expect(linkView("")).toEqual({ kind: "empty" });
    expect(linkView("—")).toEqual({ kind: "empty" });
    expect(linkView(undefined)).toEqual({ kind: "empty" });
  });
});

describe("FieldLink", () => {
  it("renders a safe link in a new tab without an opener", () => {
    const html = renderToStaticMarkup(<FieldLink value="https://example.com/doc" />);
    expect(html).toContain('href="https://example.com/doc"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });
  it("a javascript: value stays plain text (no anchor, no href)", () => {
    const html = renderToStaticMarkup(<FieldLink value="javascript:alert(document.cookie)" />);
    expect(html).not.toContain("<a");
    expect(html).not.toContain("href");
    expect(html).toContain("javascript:alert(document.cookie)");
  });
  it("shows — when empty", () => {
    expect(renderToStaticMarkup(<FieldLink value="" />)).toContain("—");
    expect(renderToStaticMarkup(<FieldLink value={null} />)).toContain("—");
  });
});
