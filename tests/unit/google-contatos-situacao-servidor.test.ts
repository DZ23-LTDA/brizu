/**
 * F21 (lado do servidor): a leitura da situação dos Contatos do Google só atende a GESTÃO da loja, devolve
 * somente a situação derivada (nunca token, e-mail ou escopo) e trata erro de leitura como "indisponível",
 * nunca como "não conectado".
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Resposta = { data: unknown; error: unknown };
const estado = vi.hoisted(() => ({
  gestao: { data: true, error: null } as { data: unknown; error: unknown },
  tabelas: {} as Record<string, { data: unknown; error: unknown }>,
  consultas: [] as string[],
  filtros: [] as string[],
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      middleware: () => b,
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
        return b;
      },
      handler:
        (h: (a: { data: unknown; context: unknown }) => unknown) =>
        async (a: { data: unknown; context: unknown }) =>
          h({ data: validar(a.data), context: a.context }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: (nome: string) => {
      estado.consultas.push(`rpc:${nome}`);
      return Promise.resolve(estado.gestao);
    },
    from: (tabela: string) => {
      estado.consultas.push(`from:${tabela}`);
      const resposta: Resposta = estado.tabelas[tabela] ?? { data: null, error: null };
      const b: Record<string, unknown> = {};
      b.select = () => b;
      b.eq = (coluna: string, valor: unknown) => {
        estado.filtros.push(`${tabela}.eq(${coluna},${String(valor)})`);
        return b;
      };
      b.in = (coluna: string, valores: unknown[]) => {
        estado.filtros.push(`${tabela}.in(${coluna},${valores.join("|")})`);
        return b;
      };
      b.maybeSingle = () => Promise.resolve(resposta);
      b.then = (ok: (r: Resposta) => unknown, ko?: (e: unknown) => unknown) =>
        Promise.resolve(resposta).then(ok, ko);
      return b;
    },
  },
}));

import { lerSituacaoDosContatos } from "@/lib/clientes/google-contatos-situacao.functions";

const LOJA = "11111111-1111-4111-8111-111111111111";
const chamar = () =>
  (lerSituacaoDosContatos as unknown as (a: unknown) => Promise<Record<string, unknown>>)({
    data: { shop_id: LOJA },
    context: { userId: "usuario-1" },
  });

const CONTATOS = "https://www.googleapis.com/auth/contacts";

beforeEach(() => {
  estado.gestao = { data: true, error: null };
  estado.consultas = [];
  estado.filtros = [];
  estado.tabelas = {
    shops: { data: { owner_id: "dono-1" }, error: null },
    professionals: { data: [{ id: "prof-1" }], error: null },
    professional_calendar_tokens: {
      data: [{ state: "CONNECTED", scope: `openid ${CONTATOS}`, refresh_token_enc: "segredo" }],
      error: null,
    },
  };
});

describe("lerSituacaoDosContatos", () => {
  it("quem não é da gestão da loja leva 'forbidden' e nada é lido do token", async () => {
    estado.gestao = { data: false, error: null };
    expect(await chamar()).toEqual({ ok: false, error: "forbidden" });
    expect(estado.consultas).toEqual(["rpc:is_shop_manager"]);
  });

  it("erro ao conferir o acesso é 'indisponível', não 'forbidden' nem liberado", async () => {
    estado.gestao = { data: null, error: { message: "x" } };
    expect(await chamar()).toEqual({ ok: false, error: "indisponivel" });
    expect(estado.consultas).toEqual(["rpc:is_shop_manager"]);
  });

  it("conectado com a permissão: 'ativo', e a resposta é SÓ a situação (sem token, e-mail ou escopo)", async () => {
    const r = await chamar();
    expect(r).toEqual({ ok: true, situacao: "ativo" });
    expect(JSON.stringify(r)).not.toContain("segredo");
    expect(JSON.stringify(r)).not.toContain("googleapis");
  });

  it("só lê a loja pedida, o dono dela e os profissionais do dono (nada de outra loja)", async () => {
    await chamar();
    expect(estado.filtros).toEqual([
      `shops.eq(id,${LOJA})`,
      `professionals.eq(shop_id,${LOJA})`,
      "professionals.eq(user_id,dono-1)",
      "professional_calendar_tokens.eq(provider,google)",
      "professional_calendar_tokens.in(professional_id,prof-1)",
    ]);
  });

  it("resposta vazia sem erro (null) é 'indisponível', não 'nenhum profissional'/'não conectado'", async () => {
    estado.tabelas.professionals = { data: null, error: null };
    expect(await chamar()).toEqual({ ok: false, error: "indisponivel" });
    estado.tabelas.professionals = { data: [{ id: "prof-1" }], error: null };
    estado.tabelas.professional_calendar_tokens = { data: null, error: null };
    expect(await chamar()).toEqual({ ok: false, error: "indisponivel" });
  });

  it("sem a permissão de Contatos: 'sem_permissao'", async () => {
    estado.tabelas.professional_calendar_tokens = {
      data: [{ state: "CONNECTED", scope: "openid email", refresh_token_enc: "x" }],
      error: null,
    };
    expect(await chamar()).toEqual({ ok: true, situacao: "sem_permissao" });
  });

  it("dono sem profissional (ou loja sem dono): 'sem_profissional', sem ler tokens", async () => {
    estado.tabelas.professionals = { data: [], error: null };
    expect(await chamar()).toEqual({ ok: true, situacao: "sem_profissional" });
    expect(estado.consultas).not.toContain("from:professional_calendar_tokens");
    estado.tabelas.shops = { data: { owner_id: null }, error: null };
    expect(await chamar()).toEqual({ ok: true, situacao: "sem_profissional" });
  });

  it.each(["shops", "professionals", "professional_calendar_tokens"])(
    "erro de leitura em %s é 'indisponível', nunca 'não conectado'",
    async (tabela) => {
      estado.tabelas[tabela] = { data: null, error: { message: "falhou" } };
      expect(await chamar()).toEqual({ ok: false, error: "indisponivel" });
    },
  );

  it("loja que não existe é 'indisponível'", async () => {
    estado.tabelas.shops = { data: null, error: null };
    expect(await chamar()).toEqual({ ok: false, error: "indisponivel" });
  });
});
