import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { LendenApi, LendenError } from "../app/lenden/api.server";

const seen: { url: string; auth: string | undefined; body: string }[] = [];
let base = "";
const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    seen.push({ url: req.url ?? "", auth: req.headers.authorization, body });
    const json = (status: number, data: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };
    if (req.url === "/redirect/api/v1/payments/p1") {
      res.writeHead(301, { Location: `${base}/elsewhere/api/v1/payments/p1` });
      return res.end();
    }
    if (req.url?.startsWith("/elsewhere")) return json(200, { payment: { id: "p1" } });
    if (req.method === "POST" && req.url === "/api/v1/payments") {
      const parsed = JSON.parse(body);
      if (parsed.externalId === "conflict") {
        return json(409, { error: { code: "external_id_conflict", message: "different amount" } });
      }
      return json(201, { payment: { id: "p1", status: "pending", amount: parsed.amount }, existing: false });
    }
    if (req.url === "/api/v1/payments/missing") return json(404, { error: { code: "not_found", message: "No such payment." } });
    if (req.url === "/api/v1/payments/html") {
      res.writeHead(502, { "Content-Type": "text/html" });
      return res.end("<h1>Bad gateway</h1>");
    }
    json(500, {});
  });
});

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

test("creates a payment with the key and a JSON body", async () => {
  const api = new LendenApi(`${base}/`, " lak_test ");
  const payment = await api.createPayment({ amount: "1250.00", externalId: "1001" });
  assert.equal(payment.id, "p1");
  const last = seen.at(-1)!;
  assert.equal(last.auth, "Bearer lak_test");
  assert.equal(JSON.parse(last.body).amount, "1250.00");
});

test("Lenden's error code comes through", async () => {
  const api = new LendenApi(base, "lak_test");
  await assert.rejects(api.createPayment({ amount: "1", externalId: "conflict" }), (e: unknown) => {
    return e instanceof LendenError && e.code === "external_id_conflict" && e.status === 409;
  });
  await assert.rejects(api.getPayment("missing"), (e: unknown) => e instanceof LendenError && e.code === "not_found");
  await assert.rejects(api.getPayment("html"), (e: unknown) => e instanceof LendenError && e.code === "http_502");
});

test("never follows a redirect with the API key", async () => {
  const api = new LendenApi(`${base}/redirect`, "lak_test");
  const before = seen.length;
  await assert.rejects(api.getPayment("p1"), (e: unknown) => e instanceof LendenError && e.code === "server_redirects");
  assert.equal(seen.slice(before).some((r) => r.url.startsWith("/elsewhere")), false);
});

test("not configured and unreachable", async () => {
  await assert.rejects(new LendenApi("", "").getPayment("p1"), (e: unknown) => e instanceof LendenError && e.code === "not_configured");
  await assert.rejects(
    new LendenApi("http://127.0.0.1:1", "lak_test").getPayment("p1"),
    (e: unknown) => e instanceof LendenError && e.code === "unreachable",
  );
});
