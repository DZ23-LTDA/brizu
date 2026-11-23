import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  select: vi.fn(),
  eq: vi.fn(),
  maybeSingle: vi.fn(),
  rpc: vi.fn(),
  checkRateLimit: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: mocks.from } }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc: mocks.rpc } }));
vi.mock("@/lib/rate-limit.server", () => ({
  checkRateLimit: mocks.checkRateLimit,
  getClientIp: () => "127.0.0.1",
}));
import { recordPublicBlogView } from "@/lib/blog-views.server";
import { Route } from "../../src/routes/api/public/blog/$slug";

const request = new Request("http://localhost/api/public/blog/qa-published", { method: "POST" });
const postId = "63c29a9a-eae8-440c-8db9-56266a3e3a53";

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("SUPABASE_URL", "http://localhost:54321");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-test-only");
  vi.stubEnv("SB_SERVICE_ROLE_KEY", "");
  const query = { select: mocks.select, eq: mocks.eq, maybeSingle: mocks.maybeSingle };
  mocks.from.mockReturnValue(query);
  mocks.select.mockReturnValue(query);
  mocks.eq.mockReturnValue(query);
  mocks.maybeSingle.mockResolvedValue({ data: { id: postId }, error: null });
  mocks.checkRateLimit.mockResolvedValue({ allowed: true });
  mocks.rpc.mockResolvedValue({ data: null, error: null });
});
afterEach(() => vi.unstubAllEnvs());

describe("public article view recording", () => {
  it("uses only the public Barber projection and a server RPC after the limiter", async () => {
    await recordPublicBlogView(request, "qa-published");
    expect(mocks.from).toHaveBeenCalledWith("blog_public_posts");
    expect(mocks.eq.mock.calls).toEqual([
      ["slug", "qa-published"],
      ["brand", "DZ23_BARBER"],
    ]);
    expect(mocks.checkRateLimit).toHaveBeenCalledWith("blog-view:qa-published:127.0.0.1", 1, 1800);
    expect(mocks.rpc).toHaveBeenCalledWith("increment_blog_view", { _post_id: postId });
  });

  it.each(["draft", "future", "other-brand"])("cannot count an invisible %s post", async () => {
    mocks.maybeSingle.mockResolvedValue({ data: null, error: null });
    await recordPublicBlogView(request, "qa-hidden");
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("does not count concurrent/repeated calls denied by the database limiter", async () => {
    mocks.checkRateLimit
      .mockResolvedValueOnce({ allowed: true })
      .mockResolvedValue({ allowed: false });
    await Promise.all([
      recordPublicBlogView(request, "qa-published"),
      recordPublicBlogView(request, "qa-published"),
    ]);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });

  it("skips malformed slugs and absent server credentials before any database work", async () => {
    await recordPublicBlogView(request, "../private");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    await recordPublicBlogView(request, "qa-published");
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("isolates dependency failures from reading and returns an empty response", async () => {
    mocks.maybeSingle.mockRejectedValue(new Error("synthetic failure"));
    const server = Route.options.server as {
      handlers: {
        POST: (context: { request: Request; params: { slug: string } }) => Promise<Response>;
      };
    };
    const response = await server.handlers.POST({ request, params: { slug: "qa-published" } });
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
