import { GET as serveByToken } from "../route";

// v1.110.2 (D-647): /api/overdue-file/<token>/<file name>.pdf, the same PDF as
// /api/overdue-file/<token>. The name is only for WhatsApp's display; the token
// alone decides what is served (a wrong name still gets the token's PDF or 404).
export async function GET(request: Request, { params }: { params: Promise<{ token: string; name: string }> }) {
  const { token } = await params;
  return serveByToken(request, { params: Promise.resolve({ token }) });
}
