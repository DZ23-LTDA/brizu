/**
 * Quest §29 — Security tests: RBAC e isolamento de tenant (anti-IDOR).
 * Verifica que o blog administrativo exige admin de plataforma. (O caso anti-IDOR
 * da consulta de cobrança Pix saiu com a rota da Woovi, 2026-11-27: só Stripe.)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

type Ctx = { userId: string; claims: Record<string, unknown> };

const memberships = new Map<string, Set<string>>(); // userId → shopIds
const admins = new Set<string>();
const requireApiAuth = vi.fn(
  async (_req: Request): Promise<Ctx> => ({
    userId: "user-x",
    claims: {},
  }),
);
const assertShopMember = vi.fn(async (ctx: Ctx, shopId: string) => {
  if (!memberships.get(ctx.userId)?.has(shopId)) {
    throw Object.assign(new Error("forbidden"), { status: 403, code: "FORBIDDEN" });
  }
});
const assertPlatformAdmin = vi.fn(async (ctx: Ctx) => {
  if (!admins.has(ctx.userId)) {
    throw Object.assign(new Error("forbidden"), { status: 403, code: "FORBIDDEN" });
  }
});
const listAdminPosts = vi.fn().mockResolvedValue({ items: [] });

vi.mock("@/lib/conta/auth-api.server", () => ({
  withApiError: (fn: unknown) => fn,
  requireApiAuth: (...a: unknown[]) => requireApiAuth(...(a as [Request])),
  assertShopMember: (...a: unknown[]) => assertShopMember(...(a as [Ctx, string])),
  assertPlatformAdmin: (...a: unknown[]) => assertPlatformAdmin(...(a as [Ctx])),
  apiOk: (data: unknown) => ({ status: 200, body: { ok: true, data } }),
  notFound: (code: string) => Object.assign(new Error(code), { status: 404, code }),
}));
vi.mock("@/lib/conteudo/blog.server", () => ({
  listAdminPosts: (...a: unknown[]) => listAdminPosts(...(a as [Record<string, unknown>])),
}));

import { Route as AdminBlogRoute } from "../../src/routes/api/admin/blog/index";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const adminBlogGet = (AdminBlogRoute.options.server as any).handlers.GET as (
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  i: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
) => Promise<any>;

beforeEach(() => {
  vi.clearAllMocks();
  memberships.clear();
  admins.clear();
});

describe("§19 RBAC: blog administrativo exige admin de plataforma", () => {
  it("usuário comum (mesmo owner de loja) é bloqueado", async () => {
    requireApiAuth.mockResolvedValueOnce({ userId: "shop-owner", claims: {} });
    memberships.set("shop-owner", new Set(["shop-A"]));
    await expect(
      adminBlogGet({ request: new Request("http://x/api/admin/blog") }),
    ).rejects.toMatchObject({ status: 403 });
    expect(listAdminPosts).not.toHaveBeenCalled();
  });

  it("admin de plataforma acessa a listagem", async () => {
    requireApiAuth.mockResolvedValueOnce({ userId: "admin-1", claims: {} });
    admins.add("admin-1");
    const res = await adminBlogGet({ request: new Request("http://x/api/admin/blog") });
    expect(res.status).toBe(200);
    expect(listAdminPosts).toHaveBeenCalledTimes(1);
  });

  it("query string inválida não quebra RBAC (fallback seguro)", async () => {
    requireApiAuth.mockResolvedValueOnce({ userId: "admin-1", claims: {} });
    admins.add("admin-1");
    const res = await adminBlogGet({
      request: new Request("http://x/api/admin/blog?brand=HACKED"),
    });
    expect(res.status).toBe(200);
    expect(listAdminPosts).toHaveBeenCalledWith({});
  });
});
