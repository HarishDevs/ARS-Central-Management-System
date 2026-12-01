import { afterAll, beforeAll, describe, expect, it } from "vitest";
import net from "node:net";
import { ccList, sendEmail as sendResendEmail } from "@/server/integrations/resend/client";
import { sendSmtpEmail, smtpTransport } from "@/server/integrations/email/smtp";
import type { EmailConfig } from "@/server/settings/values";

// v1.100.0 (D-525, owner: "it should be sent to the user and user's the
// manager"): the email sender copies people (CC) through Resend and SMTP.
describe("ccList", () => {
  it("keeps clean, distinct addresses and never the 'to' address", () => {
    expect(ccList({ to: "Person@x.test", cc: ["m@x.test", "person@x.test", "M@x.test", "", "a\r\nBcc: evil@x.test"] })).toEqual(["m@x.test"]);
    expect(ccList({ to: "p@x.test" })).toEqual([]);
  });
});

describe("Resend", () => {
  it("sends cc in the request body", async () => {
    let body: Record<string, unknown> = {};
    const fetchMock = (async (_url: string, init: { body: string }) => {
      body = JSON.parse(init.body) as Record<string, unknown>;
      return new Response(JSON.stringify({ id: "re_1" }), { status: 200 });
    }) as unknown as typeof fetch;
    const config = { apiKey: "re_test", fromName: "ARS CMS", fromAddress: "no_reply@x.test", replyTo: null } as unknown as EmailConfig;
    await sendResendEmail(config, { to: "p@x.test", cc: ["m@x.test"], subject: "S", text: "T" }, { fetch: fetchMock });
    expect(body.to).toBe("p@x.test");
    expect(body.cc).toEqual(["m@x.test"]);
    await sendResendEmail(config, { to: "p@x.test", subject: "S", text: "T" }, { fetch: fetchMock });
    expect(body.cc).toBeUndefined();
  });
});

describe("SMTP", () => {
  let server: net.Server;
  let port = 0;
  const seen: string[] = [];
  beforeAll(async () => {
    server = net.createServer((socket) => {
      let inData = false;
      let buffer = "";
      socket.write("220 relay.test ESMTP\r\n");
      socket.on("data", (chunk) => {
        buffer += chunk.toString();
        let at: number;
        while ((at = buffer.indexOf("\r\n")) >= 0) {
          const line = buffer.slice(0, at);
          buffer = buffer.slice(at + 2);
          if (inData) {
            if (line === ".") {
              inData = false;
              socket.write("250 OK queued\r\n");
            } else seen.push(line);
            continue;
          }
          seen.push(line);
          if (/^EHLO/i.test(line)) socket.write("250-relay.test\r\n250 8BITMIME\r\n");
          else if (/^DATA/i.test(line)) {
            inData = true;
            socket.write("354 go ahead\r\n");
          } else if (/^QUIT/i.test(line)) socket.end("221 bye\r\n");
          else socket.write("250 OK\r\n");
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as net.AddressInfo).port;
  });
  afterAll(() => server.close());

  it("delivers to the person and the copied manager, with a Cc header", async () => {
    const transport = smtpTransport({ host: "127.0.0.1", port, security: "RELAY", user: "no_reply@cms.arssteels.net", password: "" });
    await sendSmtpEmail({ name: "ARS CMS", address: "no_reply@cms.arssteels.net" }, { to: "person@x.test", cc: ["manager@x.test"], subject: "Overdue", text: "Hello", attachments: [{ filename: "r.pdf", content: new Uint8Array([37, 80, 68, 70]) }] }, transport, "SMTP");
    expect(seen).toContain("RCPT TO:<person@x.test>");
    expect(seen).toContain("RCPT TO:<manager@x.test>");
    expect(seen.some((line) => /^Cc: manager@x\.test$/i.test(line))).toBe(true);
    expect(seen.some((line) => /filename=r\.pdf/.test(line))).toBe(true);
  });
});
