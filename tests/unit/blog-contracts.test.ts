import { describe, it, expect } from "vitest";

import {
  BLOG_ENDPOINTS,
  getBlogGenerationStatus,
  runBlogGeneration,
  normalizeBlogStatus,
  normalizeBlogOrigin,
  normalizeBlogBrand,
  normalizeBlogVertical,
} from "@/lib/contracts/blog.contract";
import { BACKEND_ENDPOINTS_REQUIRED } from "@/lib/contracts";

const REQUIRED_PATHS = [
  "GET /api/public/blog",
  "GET /api/public/blog/:slug",
  "GET /api/admin/blog",
  "GET /api/admin/blog/:id",
  "PATCH /api/admin/blog/:id",
  "POST /api/admin/blog/:id/publish",
  "POST /api/admin/blog/:id/unpublish",
  "DELETE /api/admin/blog/:id",
  "GET /api/admin/blog/generation/status",
  "POST /api/admin/blog/generation/run",
];

describe("contratos de blog", () => {
  it("declara todos os endpoints exigidos do backend", () => {
    const declared = BLOG_ENDPOINTS.map((e) => `${e.method} ${e.pathProposed}`);
    for (const path of REQUIRED_PATHS) expect(declared).toContain(path);
  });

  it("expõe os endpoints de blog na lista entregue ao backend", () => {
    expect(BACKEND_ENDPOINTS_REQUIRED.filter((e) => e.domain === "BLOG")).toHaveLength(
      BLOG_ENDPOINTS.length,
    );
  });

  it("exige autenticação em todas as rotas administrativas", () => {
    for (const e of BLOG_ENDPOINTS.filter((x) => x.pathProposed.startsWith("/api/admin"))) {
      expect(e.authRequired).toBe(true);
    }
  });

  // A intenção original era boa — impedir sucesso fabricado — mas a asserção
  // exigia literalmente BACKEND_NOT_IMPLEMENTED, o que travava a implementação:
  // ligar o contrato nas rotas /api/admin/blog/generation/{status,run}, que já
  // existiam e funcionavam, quebrava a suíte. O que importa continua garantido:
  // sem servidor alcançável, NUNCA devolver ok:true.
  it("nunca simula sucesso — sem sessão/servidor, o resultado é erro honesto", async () => {
    for (const result of [await getBlogGenerationStatus(), await runBlogGeneration()]) {
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBeTruthy();
        expect(result.message.length).toBeGreaterThan(0);
      }
    }
  });

  it("normaliza status, origem, marca e vertical com padrões seguros", () => {
    expect(normalizeBlogStatus("scheduled")).toBe("scheduled");
    expect(normalizeBlogStatus("whatever")).toBe("draft");
    expect(normalizeBlogOrigin("AI_GENERATED")).toBe("AI_GENERATED");
    expect(normalizeBlogOrigin(null)).toBe("EDITORIAL");
    expect(normalizeBlogBrand("DZ23_BEAUTY")).toBe("DZ23_BEAUTY");
    expect(normalizeBlogBrand(undefined)).toBe("DZ23_BARBER");
    expect(normalizeBlogVertical("BEAUTY")).toBe("BEAUTY");
    expect(normalizeBlogVertical(null)).toBe("BARBERSHOP");
  });
});
