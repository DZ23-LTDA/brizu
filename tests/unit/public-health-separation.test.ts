import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type GetHandler = () => Response | Promise<Response>;

const state = vi.hoisted(() => ({
  handlers: new Map<string, GetHandler>(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: (path: string) => (options: { server: { handlers: { GET: GetHandler } } }) => {
    state.handlers.set(path, options.server.handlers.GET);
    return options;
  },
}));

await import("@/routes/api/public/live");
await import("@/routes/api/public/ready");
await import("@/routes/api/public/health");

function get(path: string): GetHandler {
  const handler = state.handlers.get(path);
  if (!handler) throw new Error(`Handler not registered: ${path}`);
  return handler;
}

describe("public liveness and readiness separation", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("SUPABASE_URL", "https://qa.example.invalid");
    vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "sb_publishable_qa_not_a_real_key");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "sb_secret_qa_service_role_not_a_real_key");
    vi.stubEnv("SB_SERVICE_ROLE_KEY", "");
    vi.stubEnv("VITE_SUPABASE_URL", "");
    vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", "");
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("reports the serving process live without probing external dependencies", async () => {
    const response = await get("/api/public/live")();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      status: "ok",
      checks: { app: { ok: true } },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps readiness and its compatibility alias dependent on both probes", async () => {
    fetchMock.mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname;
      // Supabase Cloud restricts the PostgREST root to service_role.
      if (path === "/rest/v1/") return new Response("{}", { status: 401 });
      return new Response("{}", { status: 200 });
    });
    for (const path of ["/api/public/ready", "/api/public/health"]) {
      const response = await get(path)();
      expect(response.status).toBe(200);
    }
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toEqual([
      "https://qa.example.invalid/auth/v1/health",
      "https://qa.example.invalid/rest/v1/marketplace_shops?select=*&limit=0",
      "https://qa.example.invalid/auth/v1/health",
      "https://qa.example.invalid/rest/v1/marketplace_shops?select=*&limit=0",
    ]);
  });

  it("fails closed when a secret Supabase key is configured as publishable", async () => {
    vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "sb_secret_must_not_be_used_here");
    const response = await get("/api/public/ready")();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      checks: { supabase: { ok: false, detail: "invalid-key-type" } },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "SUPABASE_SERVICE_ROLE_KEY"] as const)(
    "returns sanitized 503 when %s is missing from the server runtime",
    async (name) => {
      vi.stubEnv(name, "");
      const response = await get("/api/public/ready")();
      const raw = await response.text();

      expect(response.status).toBe(503);
      expect(JSON.parse(raw)).toMatchObject({
        status: "degraded",
        checks: {
          app: { ok: true },
          supabase: { ok: false, detail: "missing-required-runtime-config" },
        },
      });
      expect(raw).not.toContain(name);
      expect(raw).not.toContain("sb_secret_qa_service_role_not_a_real_key");
      expect(raw).not.toContain("sb_publishable_qa_not_a_real_key");
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("keeps liveness healthy when readiness configuration is absent", async () => {
    vi.stubEnv("SUPABASE_URL", "");
    vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");

    const response = await get("/api/public/live")();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "ok", checks: { app: { ok: true } } });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
