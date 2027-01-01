import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * R64-A, commit 1. O ataque: quem tinha um convite registrava o e-mail de OUTRA pessoa, com senha
 * própria e já confirmado (createUser com email_confirm), e virava dona. Agora o servidor não cria
 * conta pelo convite: só resgata para a conta da sessão, e a RPC recusa e-mail não confirmado (3321,
 * tests/sql/convite-de-posse.sql).
 */
const banco = vi.hoisted(() => ({
  resposta: { ok: true, shop_id: "loja-1", error: null } as Record<string, unknown>,
  rpcs: [] as Array<{ nome: string; args: Record<string, unknown> }>,
  situacao: "invited" as string,
  recusa: "",
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const b = {
      protegida: false,
      validar: (d: unknown) => d,
      middleware: () => {
        b.protegida = true;
        return b;
      },
      validator: (v: (d: unknown) => unknown) => {
        b.validar = v;
        return b;
      },
      handler: (h: (a: { data: unknown; context: unknown }) => unknown) =>
        Object.assign(
          async (a: { data: unknown; context: unknown }) =>
            h({ data: b.validar(a.data), context: a.context }),
          { protegida: b.protegida },
        ),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/plataforma/platform-auth.server", () => ({ assertSuperAdmin: async () => {} }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (tabela: string) => {
      const b: Record<string, unknown> = {};
      b.select = () => b;
      b.eq = () => b;
      b.maybeSingle = async () => ({
        data:
          tabela === "shops"
            ? { id: "loja-1", name: "Loja", claim_status: banco.situacao, ramos: ["salao"] }
            : { id: "i1", shop_id: "loja-1", status: "active", expires_at: "2099-01-01T00:00:00Z" },
        error: null,
      });
      return b;
    },
    rpc: async (nome: string, args: Record<string, unknown>) => {
      banco.rpcs.push({ nome, args });
      if (banco.recusa) return { data: null, error: { message: banco.recusa } };
      return { data: [banco.resposta], error: null };
    },
    // qualquer uso do Auth administrativo pelo convite é a falha voltando
    get auth(): never {
      throw new Error("o convite de posse não pode mexer em contas");
    },
  },
}));

const convite = await import("@/lib/loja/shop-claim.functions");
const importacao = await import("@/lib/loja/marketplace-import.functions");
const { caminhoSemToken } = await import("@/lib/infra/lovable-error-reporting");
type Fn = ((a: { data: unknown; context: unknown }) => Promise<Record<string, unknown>>) & {
  protegida: boolean;
};
const reivindicar = convite.claimShopAsAuthedUser as unknown as Fn;
const abrir = convite.inspectShopClaimInvite as unknown as Fn;
const token = "t".repeat(32);

beforeEach(() => {
  banco.resposta = { ok: true, shop_id: "loja-1", error: null };
  banco.rpcs = [];
  banco.situacao = "invited";
  banco.recusa = "";
});

describe("convite de posse da loja", () => {
  it("ataque: não existe resgate público; o único exige sessão", () => {
    expect(Object.keys(convite).sort()).toEqual([
      "claimShopAsAuthedUser",
      "inspectShopClaimInvite",
    ]);
    expect(reivindicar.protegida).toBe(true);
  });

  it("ataque: e-mail e conta mandados no corpo não valem; a loja vai para a conta da sessão", async () => {
    await reivindicar({
      data: {
        token,
        ramos: ["tattoo", "salao"],
        email: "vitima@exemplo.com",
        password: "senha-do-atacante",
        _user_id: "outra",
      },
      context: { userId: "conta-da-sessao" },
    });
    expect(banco.rpcs).toHaveLength(1);
    expect(banco.rpcs[0]!.args._user_id).toBe("conta-da-sessao");
    expect(banco.rpcs[0]!.args._ramos).toEqual(["tattoo", "salao"]);
    expect(JSON.stringify(banco.rpcs[0]!.args)).not.toContain("vitima");
  });

  it("a recusa do banco (e-mail não confirmado) chega à tela", async () => {
    banco.resposta = { ok: false, shop_id: null, error: "email_not_confirmed" };
    await expect(
      reivindicar({ data: { token, ramos: ["tattoo"] }, context: { userId: "u" } }),
    ).rejects.toThrow("email_not_confirmed");
  });

  it.each([
    ["sem ramo", undefined],
    ["lista vazia", []],
    ["ramo que não existe", ["padaria"]],
  ])("ATAQUE: resgatar com %s não chega ao banco, então não gasta o convite", async (_, ramos) => {
    await expect(
      reivindicar({ data: { token, ramos }, context: { userId: "u" } }),
    ).rejects.toThrow();
    expect(banco.rpcs).toEqual([]);
  });

  it("a abertura segue a regra do banco: loja reivindicada ou fora do catálogo não abre", async () => {
    const aberto = await abrir({ data: { token }, context: {} });
    expect(aberto.ok).toBe(true);
    // o ramo que a importação marcou chega à tela, para a dona confirmar ou trocar
    expect(aberto.shop).toMatchObject({ ramos: ["salao"] });
    banco.situacao = "claimed";
    expect((await abrir({ data: { token }, context: {} })).error).toBe("already_claimed");
    banco.situacao = "removed";
    expect((await abrir({ data: { token }, context: {} })).error).toBe("invite_inactive");
  });

  it("em todo o src, só o código do WhatsApp cria conta já confirmada, e o e-mail digitado só entra provado por código", () => {
    const comConfirmacao = readdirSync("src", { recursive: true, encoding: "utf8" })
      .filter((f) => /\.tsx?$/.test(f))
      .filter((f) => /email_confirm\s*:/.test(readFileSync(join("src", f), "utf8")))
      .map((f) => f.replaceAll("\\", "/"));
    expect(comConfirmacao).toEqual([
      "lib/conta/email-da-conta.functions.ts",
      "lib/conta/entrada-whatsapp.server.ts",
      "lib/conta/resgate.functions.ts",
    ]);
    // o primeiro não cria conta, e confere o código enviado àquela caixa antes de confirmar
    const doEmail = readFileSync("src/lib/conta/email-da-conta.functions.ts", "utf8");
    expect(doEmail).not.toContain("createUser");
    const conferencia = doEmail.indexOf("brizu_conferir_email_da_conta");
    expect(conferencia).toBeGreaterThan(0);
    expect(conferencia).toBeLessThan(doEmail.search(/email_confirm\s*:/));
    // o terceiro também não cria: o e-mail foi provado por código no pedido, e o link do fim só chega nele
    const doResgate = readFileSync("src/lib/conta/resgate.functions.ts", "utf8");
    expect(doResgate).not.toContain("createUser");
    const link = doResgate.indexOf("brizu_abrir_conclusao_do_resgate");
    expect(link).toBeGreaterThan(0);
    expect(link).toBeLessThan(doResgate.search(/email_confirm\s*:/));
  }, 30_000);
});

describe("emitir e revogar o convite pela plataforma", () => {
  const LOJA = "11111111-1111-4111-8111-111111111111";
  const emitir = importacao.generateClaimInviteForShop as unknown as Fn;
  const revogar = importacao.revokeClaimInviteForShop as unknown as Fn;
  const contexto = { userId: "admin-1" };

  it("tudo numa rotina do banco: o app não grava a situação da loja por fora", async () => {
    const r = await emitir({ data: { shop_id: LOJA }, context: contexto });
    await revogar({ data: { shop_id: LOJA }, context: contexto });
    expect(banco.rpcs.map((x) => x.nome)).toEqual([
      "brizu_emitir_convite_de_posse",
      "brizu_revogar_convite_de_posse",
    ]);
    // o banco guarda só o hash; o token só volta para quem emitiu
    expect(JSON.stringify(banco.rpcs)).not.toContain(String(r.token));
  });

  it("ataque: revogar com a tela antiga em loja que já tem dona vira erro, nunca sucesso", async () => {
    banco.recusa = "Este negócio já tem dona. Atualize a página.";
    await expect(revogar({ data: { shop_id: LOJA }, context: contexto })).rejects.toThrow(
      "já tem dona",
    );
    await expect(emitir({ data: { shop_id: LOJA }, context: contexto })).rejects.toThrow(
      "já tem dona",
    );
  });
});

it("o relato de erro que sai do Brizu não leva o token do convite", () => {
  const t = "0a1b2c3d".repeat(8);
  expect(caminhoSemToken(`/reivindicar/convite/${t}`)).toBe("/reivindicar/convite/[oculto]");
  expect(caminhoSemToken(`/ativar/${t}`)).toBe("/ativar/[oculto]");
  expect(caminhoSemToken("/admin/financeiro/recebimentos")).toBe("/admin/financeiro/recebimentos");
});
