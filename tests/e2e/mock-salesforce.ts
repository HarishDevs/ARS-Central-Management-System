import http from "node:http";
import { demoOrder, FakeOrg } from "../helpers/fake-salesforce";

// v1.130.0 (D-828): a local stand-in for Salesforce's REST API for the
// end-to-end tests (a spec points the Salesforce connection's instance
// address here). Made-up demo orders only (tests/helpers/fake-salesforce.ts),
// never real records; every order carries a fake password and PAN on
// purpose: the app must never read or show them. It answers the object list,
// describes and the queries Salesforce rules build (read-only: GETs only).
// GET /soqls lists the queries received; POST /soqls/reset clears them and
// puts the demo orders back. (v1.120.0's Dealer 360 version was retired with
// Dealer 360 in v1.130.0, D-820.)
export const MOCK_SALESFORCE_PORT = Number(process.env.E2E_SF_MOCK_PORT ?? Number(process.env.E2E_MOCK_PORT ?? 4011) + 1);
export const MOCK_SALESFORCE_URL = `http://127.0.0.1:${MOCK_SALESFORCE_PORT}`;
export const E2E_SF_OWNER_EMAIL = "e2e_req@example.test";

export function seedOrders() {
  return [
    demoOrder(1, { Stage__c: "Approved", Owner: { Email: E2E_SF_OWNER_EMAIL, Name: "Demo Owner" } }),
    demoOrder(2, { Stage__c: "Approved", Owner: { Email: "nobody@example.test", Name: "Demo Nobody" } }),
    demoOrder(3, { Stage__c: "New" }),
  ];
}
const org = new FakeOrg();
org.orders = seedOrders();

export function startMockSalesforce(): Promise<http.Server> {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (url.pathname === "/soqls") return send(200, org.received);
    if (url.pathname === "/soqls/reset") {
      org.received.length = 0;
      org.orders = seedOrders();
      return send(200, { ok: true });
    }
    if (request.method !== "GET") return send(405, [{ errorCode: "METHOD_NOT_ALLOWED", message: "The mock is read-only." }]);
    const { status, body } = org.answer(`${url.pathname}${url.search}`);
    send(status, body);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(MOCK_SALESFORCE_PORT, "127.0.0.1", () => {
      server.unref();
      resolve(server);
    });
  });
}
