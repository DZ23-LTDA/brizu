// Disposable HTTP fixture. No external URLs, credentials, recipients, or logs.
import http from "node:http";

const token = process.env.QA_CONTROL_TOKEN;
if (!token) throw new Error("fixture_control_required");
let mode = "ok";
let deliveries = [];
let blocked = 0;
const json = (res, code, value) => {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(value));
};
const server = http.createServer(async (req, res) => {
  const path = new URL(req.url, "http://fixture").pathname;
  if (path === "/__control") {
    if (req.headers["x-qa-control"] !== token) return json(res, 401, {});
    const chunks = [];
    for await (const chunk of req) {
      chunks.push(chunk);
      if (Buffer.concat(chunks).length > 4096) return json(res, 413, {});
    }
    if (req.method === "POST") {
      const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
      if (!["ok", "missing_receipt", "failure", "disconnect"].includes(body.mode))
        return json(res, 400, {});
      mode = body.mode;
      if (body.reset === true) deliveries = [];
    }
    return json(res, 200, { mode, deliveries, blocked });
  }
  if (path.startsWith("/rest/v1/")) {
    if (req.headers.apikey !== process.env.SUPABASE_SERVICE_ROLE_KEY) return json(res, 401, {});
    const upstream = http.request(
      {
        hostname: "rest",
        port: 3000,
        path: req.url.slice("/rest/v1".length),
        method: req.method,
        headers: { ...req.headers, host: "rest:3000" },
      },
      (response) => {
        res.writeHead(response.statusCode, response.headers);
        response.pipe(res);
      },
    );
    upstream.on("error", () => json(res, 503, { code: "FIXTURE_REST_UNAVAILABLE" }));
    req.pipe(upstream);
    return;
  }
  if (req.method === "POST" && /^\/message\/sendText\/qa-[ab]$/.test(path)) {
    if (req.headers.apikey !== process.env.EVOLUTION_API_KEY) return json(res, 401, {});
    // Consume and discard the body. Keep only a fixture instance and sequence.
    for await (const chunk of req) {
      void chunk;
    }
    deliveries.push({ instance: path.split("/").at(-1), sequence: deliveries.length + 1 });
    await new Promise((resolve) => setTimeout(resolve, 150));
    if (mode === "disconnect") return req.socket.destroy();
    if (mode === "failure") return json(res, 500, { error: "synthetic_provider_failure" });
    if (mode === "missing_receipt") return json(res, 200, {});
    return json(res, 200, { key: { id: `qa-receipt-${deliveries.length}` } });
  }
  blocked++;
  json(res, 404, { code: "FIXTURE_ROUTE_NOT_ALLOWED" });
});
server.listen(8080, "0.0.0.0");
for (const signal of ["SIGTERM", "SIGINT"])
  process.on(signal, () => server.close(() => process.exit(0)));
