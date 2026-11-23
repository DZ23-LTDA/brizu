import { execFile } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const exec = promisify(execFile);

async function candidate(mode: "ok" | "catalog-failure" | "external-redirect") {
  const server = createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (url.pathname === "/sou-cliente" && !url.search) {
      res.writeHead(307, {
        location:
          mode === "external-redirect" ? "https://example.invalid/" : "/sou-cliente?pagina=1",
      });
      res.end();
      return;
    }
    if (url.pathname.startsWith("/api/public/")) {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({ status: "ok", checks: { app: { ok: true }, supabase: { ok: true } } }),
      );
      return;
    }
    res.statusCode = mode === "catalog-failure" && url.pathname === "/sou-cliente" ? 500 : 200;
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end(
      `<html><head><title>Candidate</title></head><body>${"synthetic public content ".repeat(10)}</body></html>`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    return await exec(
      process.execPath,
      ["scripts/check-candidate-http.mjs", `http://127.0.0.1:${port}`],
      { timeout: 10000 },
    );
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

describe("candidate HTTP release gate", () => {
  it("accepts healthy public routes after the catalog normalizes its query", async () => {
    const result = await candidate("ok");
    expect(JSON.parse(result.stdout).status).toBe("pass_candidate_http");
  });

  it("rejects catalog HTTP 500 even when readiness returned 200", async () => {
    await expect(candidate("catalog-failure")).rejects.toMatchObject({
      stderr: expect.stringContaining("/sou-cliente: candidate must serve HTTP 200"),
    });
  });

  it("rejects a redirect outside the candidate before requesting that host", async () => {
    await expect(candidate("external-redirect")).rejects.toMatchObject({
      stderr: expect.stringContaining("redirect left the candidate"),
    });
  });
});
