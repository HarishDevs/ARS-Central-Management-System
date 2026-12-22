import http from "node:http";

// D-172: a local stand-in for Anthropic's Messages API, for the end-to-end
// and load tests (the app reaches it through AI_CLAUDE_BASE_URL, which only
// accepts https or this machine). 300 ms per call. First call: asks for
// approvals_waiting_for_me; second: answers "Answer for <name>: <n> waiting."
// using the tool result and the name in the app's instructions, so a reply
// reaching the wrong person would show. GET /stats gives the peak number of
// calls in flight.
// v1.119.0 (D-698): in an All modules chat, a question with "everything" or
// "across" asks for my_workspace_overview and tasks_list together (one round,
// two lookups); the answer then has a section per module, with the first record
// number it was given written as a link to its page. Other questions are as before.
// v1.72.1: E2E_MOCK_PORT lets a second checkout (a git worktree) run its own copy alongside.
export const MOCK_PROVIDER_PORT = Number(process.env.E2E_MOCK_PORT ?? 4011);
let inFlight = 0;
let peak = 0;
let calls = 0;
const RECORD = /^[A-Z][A-Z0-9]{1,9}-\d{4}-\d{3,8}$/;

// The first object in the data with an in-app link and a record number.
function firstRecord(value: unknown): { number: string; link: string } | null {
  if (!value || typeof value !== "object") return null;
  if (!Array.isArray(value)) {
    const entries = Object.values(value as Record<string, unknown>);
    const link = (value as Record<string, unknown>).link;
    const number = entries.find((item) => typeof item === "string" && RECORD.test(item));
    if (typeof link === "string" && link.startsWith("/users/") && typeof number === "string") return { number, link };
  }
  for (const item of Array.isArray(value) ? value : Object.values(value as Record<string, unknown>)) {
    const found = firstRecord(item);
    if (found) return found;
  }
  return null;
}

export function startMockProvider(): Promise<http.Server> {
  const server = http.createServer((request, response) => {
    if (request.method === "GET" && request.url === "/stats") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ peak, calls, inFlight }));
      return;
    }
    if (request.method === "POST" && request.url === "/stats/reset") {
      peak = 0;
      calls = 0;
      response.writeHead(204).end();
      return;
    }
    let raw = "";
    request.on("data", (chunk) => (raw += chunk));
    request.on("end", () => {
      inFlight += 1;
      calls += 1;
      peak = Math.max(peak, inFlight);
      setTimeout(() => {
        inFlight -= 1;
        try {
          const body = JSON.parse(raw) as { system: string; messages: { content: unknown }[] };
          const name = /You are helping (.+?)\. Today/.exec(body.system)?.[1] ?? "?";
          const last = body.messages[body.messages.length - 1]!;
          const content = Array.isArray(last.content) ? (last.content as { type?: string; content?: string }[]) : null;
          response.writeHead(200, { "content-type": "application/json" });
          const question = String(([...body.messages].reverse().find((message) => typeof message.content === "string")?.content as string | undefined) ?? "");
          const allModules = body.system.includes("ALL MODULES chat");
          if (allModules && content?.[0]?.type === "tool_result" && content.some((item) => (item as { tool_use_id?: string }).tool_use_id === "all1")) {
            const results = content.map((item) => JSON.parse(item.content ?? "{}"));
            const record = firstRecord(results.map((result) => result.data));
            const lines = [`All modules answer for ${name}.`, "### Tasks", record ? `[${record.number}](${record.link}) is open.` : "Nothing open.", "### Approvals", "Nothing waiting."];
            response.end(JSON.stringify({ model: "mock-claude", content: [{ type: "text", text: lines.join("\n") }], usage: { input_tokens: 40, output_tokens: 12 } }));
          } else if (allModules && /everything|across/i.test(question) && !content) {
            response.end(JSON.stringify({ model: "mock-claude", content: [{ type: "tool_use", id: "all1", name: "my_workspace_overview", input: { scope: "mine" } }, { type: "tool_use", id: "all2", name: "tasks_list", input: { scope: "mine", view: "open" } }], usage: { input_tokens: 20, output_tokens: 6 } }));
          } else if (content?.[0]?.type === "tool_result") {
            const data = JSON.parse(content[0].content ?? "{}").data ?? {};
            response.end(JSON.stringify({ model: "mock-claude", content: [{ type: "text", text: `Answer for ${name}: ${data.pending ?? "?"} waiting.` }], usage: { input_tokens: 30, output_tokens: 8 } }));
          } else {
            response.end(JSON.stringify({ model: "mock-claude", content: [{ type: "tool_use", id: "tu1", name: "approvals_waiting_for_me", input: {} }], usage: { input_tokens: 20, output_tokens: 4 } }));
          }
        } catch {
          response.writeHead(400).end("{}");
        }
      }, 300);
    });
  });
  server.unref(); // never keeps the test runner alive
  return new Promise((resolve) => server.listen(MOCK_PROVIDER_PORT, "127.0.0.1", () => resolve(server)));
}
