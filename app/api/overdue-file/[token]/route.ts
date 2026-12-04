import { clientIpFrom } from "@/lib/http/client-ip";
import { logError } from "@/lib/logging/logger";
import { overLimit } from "@/server/security/limits";
import { readReportLink, TOKEN_PATTERN } from "@/server/reports/overdue/links";

// v1.110.0 (D-645): the PDF of a WhatsApp overdue message, fetched by
// CEOITBox / Meta (who can't sign in). The address's secret (256 random bits;
// only its hash is stored) is the key; it serves one recipient's PDF of one
// day and stops after 48 hours. Unknown, made-up or expired: the same 404.
// GET only; nothing is listed, nothing can be changed.
const notFound = () => new Response("Not found.", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
const PER_IP_PER_MINUTE = 60;

export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token: raw } = await params;
  const token = raw.replace(/\.pdf$/i, "");
  if (!TOKEN_PATTERN.test(token)) return notFound();
  const ip = clientIpFrom((name) => request.headers.get(name)) ?? "unknown";
  if ((await overLimit(`overdue-file-ip:${ip}`, PER_IP_PER_MINUTE)) || (await overLimit(`overdue-file:${token.slice(0, 12)}`, 30))) {
    return new Response("Too many requests.", { status: 429, headers: { "Retry-After": "60", "Content-Type": "text/plain; charset=utf-8" } });
  }
  try {
    const file = await readReportLink(token);
    if (!file) return notFound();
    return new Response(new Uint8Array(file.pdf), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${file.fileName.replace(/[^A-Za-z0-9._-]/g, "_")}"`,
        "Content-Length": String(file.pdf.length),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Robots-Tag": "noindex",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  } catch (error) {
    logError("overdue file failed", error);
    return notFound();
  }
}
