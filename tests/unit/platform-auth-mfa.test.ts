/**
 * REQ-TOTP-05: poder de super_admin exige o segundo fator (aal2) NO SERVIDOR.
 *
 * 1) A guarda central (src/lib/plataforma/platform-auth.server.ts): sem o papel, recusa;
 *    com o papel e sessão aal1 (sem segundo fator), recusa com "mfa_required";
 *    só com o papel E aal2 passa. A variante booleana trata super_admin sem
 *    segundo fator como não super_admin. Falha da RPC nunca vira "não é admin".
 * 2) Cobertura: toda server function dos módulos da área /platform chama a
 *    guarda com o contexto inteiro (as claims vão junto), exceto as públicas
 *    listadas aqui com o motivo. Uma função nova sem guarda faz este teste falhar.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";
import {
  assertSuperAdmin,
  isSuperAdmin,
  temSegundoFator,
} from "@/lib/plataforma/platform-auth.server";
import type { TypedSupabase } from "@/lib/plataforma/platform-auth.server";

const banco = vi.hoisted(() => ({
  admin: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return banco.admin;
  },
}));

const sessao = (papel: boolean | "erro") =>
  makeSupabaseMock(
    {},
    {
      rpc: {
        has_role: () => {
          if (papel === "erro") throw new Error("banco caiu");
          return papel;
        },
      },
    },
  ) as unknown as TypedSupabase;

// O papel é o mesmo no banco para a sessão (aal2) e para o servidor (sem aal2,
// só para escolher a mensagem): os dois dublês respondem igual.
const ctx = (papel: boolean | "erro", claims: unknown) => {
  banco.admin = sessao(papel) as unknown as typeof banco.admin;
  return { supabase: sessao(papel), userId: "admin-1", claims };
};

describe("guarda da plataforma exige o segundo fator", () => {
  it("super_admin com aal2 passa", async () => {
    await expect(assertSuperAdmin(ctx(true, { aal: "aal2" }))).resolves.toBeUndefined();
    await expect(isSuperAdmin(ctx(true, { aal: "aal2" }))).resolves.toBe(true);
  });

  it("super_admin SEM segundo fator (aal1, sem claim, claims vazias) é recusado: mfa_required", async () => {
    for (const claims of [{ aal: "aal1" }, {}, undefined, null, "aal2", { aal: "AAL2" }]) {
      await expect(assertSuperAdmin(ctx(true, claims))).rejects.toThrow("mfa_required");
      await expect(isSuperAdmin(ctx(true, claims))).resolves.toBe(false);
    }
  });

  it("sem o papel é recusado mesmo com aal2 (o segundo fator não dá o papel)", async () => {
    await expect(assertSuperAdmin(ctx(false, { aal: "aal2" }))).rejects.toThrow(
      "Forbidden: super_admin only",
    );
    await expect(isSuperAdmin(ctx(false, { aal: "aal2" }))).resolves.toBe(false);
  });

  it("falha da RPC vira erro, nunca 'não é admin' (com e sem aal2)", async () => {
    await expect(assertSuperAdmin(ctx("erro", { aal: "aal2" }))).rejects.toThrow("banco caiu");
    await expect(isSuperAdmin(ctx("erro", { aal: "aal2" }))).rejects.toThrow("banco caiu");
    await expect(assertSuperAdmin(ctx("erro", { aal: "aal1" }))).rejects.toThrow("banco caiu");
  });

  it("sem aal2, quem NÃO é super_admin recebe Forbidden (não mfa_required)", async () => {
    await expect(assertSuperAdmin(ctx(false, { aal: "aal1" }))).rejects.toThrow(
      "Forbidden: super_admin only",
    );
  });

  it("temSegundoFator só aceita a claim aal exatamente 'aal2'", () => {
    expect(temSegundoFator({ aal: "aal2", amr: [{ method: "totp" }] })).toBe(true);
    expect(temSegundoFator({ aal: "aal1" })).toBe(false);
    expect(temSegundoFator(undefined)).toBe(false);
  });
});

// Módulos cujas server functions servem a área /platform.
const MODULOS = [
  "src/lib/loja/barber-catalog.server.ts",
  "src/lib/plataforma/billing-override.functions.ts",
  "src/lib/plataforma/devolucao-do-plano.functions.ts",
  "src/lib/loja/marketplace-import.functions.ts",
  "src/lib/plataforma/platform-centers.functions.ts",
  "src/lib/plataforma/platform-contestacoes.functions.ts",
  "src/lib/plataforma/platform-errors.functions.ts",
  "src/lib/plataforma/platform-exclusoes.functions.ts",
  "src/lib/plataforma/platform-ops.functions.ts",
  "src/lib/plataforma/platform-shops.functions.ts",
  "src/lib/plataforma/platform-users.functions.ts",
  "src/lib/plataforma/pre-registration.server.ts",
  "src/lib/sofia/sofia-action-review-list.functions.ts",
  "src/lib/sofia/sofia-concierge-status.functions.ts",
  "src/lib/sofia/sofia-manager-alerts.functions.ts",
  "src/lib/sofia/sofia-manager-timeline.functions.ts",
  "src/lib/sofia/sofia-manager-trend.functions.ts",
  "src/lib/sofia/sofia-manager.functions.ts",
  "src/lib/sofia/sofia-opportunity-dashboard.functions.ts",
  "src/lib/sofia/sofia-quality-dashboard.functions.ts",
  "src/lib/sofia/sofia-relationship-dashboard.functions.ts",
  "src/lib/sofia/sofia-sales-dashboard.functions.ts",
  "src/lib/sofia/sofia-sales-status.functions.ts",
  "src/lib/sofia/sofia-shop-health.functions.ts",
];

// Públicas de propósito (não são da plataforma), com o motivo.
const PUBLICAS: Record<string, string> = {
  searchBarberCatalog: "busca pública do catálogo",
  getBarberCatalogProfile: "perfil público do catálogo",
  getVitrineDaLoja: "vitrine pública da loja",
  getIdentidadeDaLojaPublicada: "nome da loja publicada no cabeçalho do /contato (R086)",
  getBarberClaimProfile: "o dono confere o próprio perfil para reivindicar",
  requestBarberProfileClaim: "o dono pede a reivindicação do próprio perfil",
  claimPreRegistration: "o convidado abre o próprio convite",
};

function serverFunctions(arquivo: string): Array<{ nome: string; corpo: string }> {
  const fonte = readFileSync(arquivo, "utf8");
  const nomes = [...fonte.matchAll(/export const (\w+) = createServerFn\(/g)].map((m) => m[1]);
  const corpos = fonte.split(/export const \w+ = createServerFn\(/).slice(1);
  expect(corpos.length, `${arquivo}: server functions não exportadas no padrão`).toBe(
    (fonte.match(/createServerFn\(/g) ?? []).length,
  );
  return nomes.map((nome, i) => ({ nome, corpo: corpos[i] }));
}

describe("toda server function da área /platform passa pela guarda com as claims", () => {
  for (const arquivo of MODULOS) {
    it(arquivo, () => {
      const fns = serverFunctions(arquivo);
      expect(fns.length).toBeGreaterThan(0);
      for (const { nome, corpo } of fns) {
        if (PUBLICAS[nome]) continue;
        expect(
          /(assertSuperAdmin|isSuperAdmin)\(context\)/.test(corpo) ||
            /reviewerClaims: context\.claims/.test(corpo),
          `${arquivo}: ${nome} não chama a guarda com o contexto (claims)`,
        ).toBe(true);
        // a conferência manual do papel, sem o segundo fator, não pode voltar
        expect(corpo, `${arquivo}: ${nome} confere super_admin à mão`).not.toMatch(
          /_role: "super_admin"/,
        );
      }
    });
  }

  it("chat da Sofia: o contexto de plataforma exige o papel E o has_role da sessão (aal2)", () => {
    const fonte = readFileSync("src/routes/api/sofia/chat.ts", "utf8");
    // a decisão: ler user_roles não basta; o has_role da própria sessão (que no
    // banco exige aal2) tem de confirmar, e a falha dele é 503, nunca "admin"
    expect(fonte).toMatch(
      /const isSuperAdmin = roles\.includes\("super_admin"\) && superAdminComMfa === true;/,
    );
    expect(fonte).toMatch(/rpc\("has_role", \{\s*_user_id: userId,\s*_role: "super_admin",\s*\}\)/);
    expect(fonte).toMatch(
      /if \(superErr\) return new Response\("Context resolution unavailable", \{ status: 503 \}\);/,
    );
    // e é a única fonte de isSuperAdmin na rota
    expect(fonte.match(/isSuperAdmin =/g)).toHaveLength(1);
  });

  it("a revisão de recomendação da Sofia leva as claims de quem revisa", () => {
    const fonte = readFileSync("src/lib/sofia/sofia-action-review.functions.ts", "utf8");
    expect(fonte).toMatch(/reviewerClaims: context\.claims/);
  });
});

describe("revisão de recomendação da Sofia: super_admin só com o segundo fator", () => {
  const REC = "00000000-0000-4000-8000-0000000000a1";
  beforeEach(() => {
    banco.admin = makeSupabaseMock(
      {
        sofia_action_recommendations: [
          { id: REC, shop_id: "loja-1", status: "recommended", created_at: "2026-12-01T00:00:00Z" },
        ],
        sofia_action_review_log: [],
      },
      { gravar: true },
    );
  });
  const revisar = async (claims: unknown) => {
    const { reviewRecommendation } = await import("@/lib/sofia/sofia-action-review.server");
    return reviewRecommendation({
      recommendationId: REC,
      newStatus: "dismissed",
      reasonCode: null,
      reviewerUserId: "admin-1",
      // não é da loja; é super_admin
      authClient: makeSupabaseMock(
        {},
        { rpc: { is_shop_staff: () => false, has_role: () => true } },
      ) as unknown as TypedSupabase,
      reviewerClaims: claims,
    });
  };

  it("super_admin sem aal2 e sem vínculo com a loja: forbidden, nada muda", async () => {
    const r = await revisar({ aal: "aal1" });
    expect(r.code).toBe("forbidden");
    expect(banco.admin!.tabelas.sofia_action_recommendations![0].status).toBe("recommended");
  });

  it("super_admin com aal2: passa da autorização", async () => {
    const r = await revisar({ aal: "aal2" });
    expect(r.code).not.toBe("forbidden");
  });
});
