import { describe, expect, it } from "vitest";
import { plainNotifyInput, type NotifyInput } from "@/server/notifications/notify";

// v1.114.0: the notification hub is the one place every message passes, so
// a formatted comment inside any message comes out as words on WhatsApp,
// push and in-app, and as a formatted HTML part (plus the plain text) by email.
const base: NotifyInput = {
  eventType: "REQUEST_REJECTED",
  userId: 1,
  title: "Rejected",
  message: "Rejected by Ravi: <p><strong>No</strong> budget</p>",
  deepLink: "https://app.example/r/1",
  entity: null,
  email: { subject: "Rejected", text: "Rejected by Ravi: <p><strong>No</strong> budget</p>\n\nOpen it: https://app.example/r/1" },
  whatsappVariables: { reason: "<p><em>No</em> budget</p>", link: "https://app.example/r/1" },
} as unknown as NotifyInput;

describe("plainNotifyInput", () => {
  it("in-app, WhatsApp and the email text never carry tags", () => {
    const out = plainNotifyInput(base);
    expect(out.message).not.toMatch(/<[a-z]/i);
    expect(out.message).toContain("No budget");
    expect(String(out.whatsappVariables?.reason)).toBe("No budget");
    expect(out.email?.text).not.toMatch(/<[a-z]/i);
    expect(out.email?.text).toContain("Open it: https://app.example/r/1");
  });
  it("the email gets a formatted HTML part with inline styles", () => {
    const out = plainNotifyInput(base);
    expect(out.email?.html).toMatch(/<strong[^>]*>No<\/strong>/);
    expect(out.email?.html).not.toMatch(/<script|class=/i);
  });
  it("a plain message is unchanged and gets no HTML part", () => {
    const plain = { ...base, message: "Rejected by Ravi: no budget", email: { subject: "Rejected", text: "Rejected by Ravi: no budget" }, whatsappVariables: { reason: "no budget" } } as NotifyInput;
    const out = plainNotifyInput(plain);
    expect(out.message).toBe("Rejected by Ravi: no budget");
    expect(out.email?.text).toBe("Rejected by Ravi: no budget");
    expect(out.email?.html).toBeUndefined();
  });
});
