import { readdirSync, readFileSync } from "node:fs";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

/*
 * R64-G, fatia 0: excluir a linha do estabelecimento apagava só o banco. A conta de pagamento, o Google, o WhatsApp e
 * a assinatura ficavam vivos lá fora, sem ninguém aqui para desligá-los. Até existir o encerramento de verdade, ninguém
 * exclui pela plataforma: tira-se o acesso com Suspender. Pela API, a recusa é provada em
 * tests/sql/estabelecimento-so-pelo-servidor.sql.
 */
const LOJA = "11111111-1111-4111-8111-111111111111";
const admin = makeSupabaseMock(
  { shops: [{ id: LOJA }], platform_audit_log: [] },
  { gravar: true },
) as unknown as SupabaseClient;

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const b = { middleware: () => b, validator: () => b, handler: (h: unknown) => h };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/plataforma/platform-auth.server", () => ({ assertSuperAdmin: async () => {} }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: admin }));

describe("a plataforma não exclui estabelecimento", () => {
  it("ATAQUE: chamar a função antiga, como super admin, não encontra nada para rodar", async () => {
    const centros: Record<string, unknown> =
      await import("@/lib/plataforma/platform-centers.functions");
    expect(centros.platformChangeShopOwner).toBeTypeOf("function");
    expect(centros.platformDeleteShop).toBeUndefined();
    const chamar = async () =>
      (centros.platformDeleteShop as (a: unknown) => unknown)({
        data: { shop_id: LOJA, reason: "teste" },
        context: { userId: "admin-1" },
      });
    await expect(chamar()).rejects.toThrow(TypeError);
    expect((await admin.from("shops").select("*")).data).toHaveLength(1);
  });

  // desfazer a importação da vitrine apaga só o cadastro importado que ninguém reivindicou (sem nada ligado lá fora):
  // tests/unit/estabelecimento-so-pelo-servidor.test.ts
  it("ATAQUE: fora o desfazer da importação, nada no app apaga a linha do estabelecimento", () => {
    const APAGA = /from\(\s*["'`]shops["'`][^)]*\)!?\s*\.delete\(/;
    for (const forma of ['.from("shops")\n  .delete()', ".from(\n'shops',\n)!.delete()"]) {
      expect(forma).toMatch(APAGA);
    }
    const achados = readdirSync("src", { recursive: true, encoding: "utf8" })
      .filter((f) => /\.tsx?$/.test(f))
      .filter((f) => APAGA.test(readFileSync(`src/${f}`, "utf8")))
      .map((f) => f.replaceAll("\\", "/"));
    expect(achados).toEqual(["lib/loja/marketplace-import.functions.ts"]);
  });
});
