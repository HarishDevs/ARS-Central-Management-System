import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PREVIEW_PARAM, previewUrl, wantsPreview } from "@/server/attachments/files";

// v1.118.1 (D-693): the live host's edge (GoDaddy's proxy behind Cloudflare)
// answers any address whose query string has a parameter named "inline" with
// its own plain-text "404 page not found"; the request never reaches the app.
// Every attachment preview broke on 17 Dec 2026. So no address the app makes may
// carry a query parameter named "inline"; the preview switch is ?view=1.
const ROOTS = ["app", "features", "lib", "server", "scripts"];

function walk(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules" && !entry.name.startsWith(".")) walk(full, out);
    } else if (/\.(tsx?|jsx?|mjs|cjs|html)$/.test(entry.name)) out.push(full.split(path.sep).join("/"));
  }
  return out;
}

// Comment lines may name the old parameter to explain the rule; code may not.
const isComment = (line: string) => /^\s*(\/\/|\*|\/\*)/.test(line);
const BANNED = [
  /[?&]inline=/, // a literal address: "/api/x?inline=1", "&inline=1"
  /\.(set|append)\(\s*["'`]inline["'`]/, // url.searchParams.set("inline", …)
  /new URLSearchParams\(\s*\{[^}]*\binline\s*:/, // new URLSearchParams({ inline: "1" })
];

describe("no query parameter named inline (D-693)", () => {
  it("no address made in app, features, lib, server or scripts uses ?inline= or &inline=", () => {
    const offenders: string[] = [];
    for (const file of ROOTS.flatMap((root) => walk(root))) {
      fs.readFileSync(file, "utf8")
        .split(/\r?\n/)
        .forEach((line, index) => {
          if (!isComment(line) && BANNED.some((pattern) => pattern.test(line))) offenders.push(`${file}:${index + 1}: ${line.trim()}`);
        });
    }
    expect(offenders).toEqual([]);
  });

  it("the scan itself catches the patterns it is meant to catch", () => {
    const hit = (line: string) => !isComment(line) && BANNED.some((pattern) => pattern.test(line));
    expect(hit("<a href={`/api/attachments/${id}?inline=1`}>")).toBe(true);
    expect(hit('const u = "/api/files/1?x=2&inline=1";')).toBe(true);
    expect(hit('url.searchParams.set("inline", "1");')).toBe(true);
    expect(hit('new URLSearchParams({ inline: "1" })')).toBe(true);
    expect(hit("// ?inline=1 used to be the switch")).toBe(false);
    expect(hit('<form className="inline">')).toBe(false);
    expect(hit("scrollIntoView({ block: \"nearest\", inline: \"nearest\" })")).toBe(false);
  });

  it("preview addresses use ?view=1", () => {
    expect(PREVIEW_PARAM).toBe("view");
    expect(previewUrl("/api/attachments/12")).toBe("/api/attachments/12?view=1");
    expect(previewUrl("/api/files/7?a=b")).toBe("/api/files/7?a=b&view=1");
    expect(previewUrl("/api/files/7")).not.toMatch(/inline/);
  });

  it("the server shows a file for ?view=1 and still for an old ?inline=1 link (local and old links)", () => {
    expect(wantsPreview(new URLSearchParams("view=1"))).toBe(true);
    expect(wantsPreview(new URLSearchParams("inline=1"))).toBe(true);
    expect(wantsPreview(new URLSearchParams(""))).toBe(false);
    expect(wantsPreview(new URLSearchParams("view=0"))).toBe(false);
    expect(wantsPreview(new URLSearchParams("view=yes"))).toBe(false);
  });
});
