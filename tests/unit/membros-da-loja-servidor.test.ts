/**
 * contatosDosMembros (servidor): quem não é dono nem administrador recebe `permitido: false` e nada é lido;
 * só voltam membros DA LOJA informada (nunca de outra); cada pessoa traz somente nome, e-mail e telefone
 * (nada do resto da conta); falha ao ler uma pessoa a deixa de fora em vez de devolver vazio.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Linha = Record<string, unknown>;
const banco = vi.hoisted(() => ({
  tabelas: {} as Record<string, Linha[]>,
  leituras: [] as string[],
  contas: {} as Record<string, Record<string, unknown> | "erro">,
  dono: true,
  erroPerfis: false,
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
    from: (nome: string) => {
      banco.leituras.push(nome);
      const filtros: Array<[string, unknown]> = [];
      let em: [string, unknown[]] | null = null;
      const b: Record<string, unknown> = {};
      b.select = () => b;
      b.eq = (c: string, v: unknown) => (filtros.push([c, v]), b);
      b.in = (c: string, v: unknown[]) => ((em = [c, v]), b);
      b.then = (ok: (r: unknown) => unknown, ko?: (e: unknown) => unknown) => {
        if (nome === "profiles" && banco.erroPerfis) {
          return Promise.resolve({ data: null, error: { message: "boom" } }).then(ok, ko);
        }
        const linhas = (banco.tabelas[nome] ?? []).filter(
          (l) =>
            filtros.every(([c, v]) => l[c] === v) && (!em || em[1].includes(l[em[0]] as unknown)),
        );
        return Promise.resolve({ data: linhas, error: null }).then(ok, ko);
      };
      return b;
    },
    auth: {
      admin: {
        getUserById: (id: string) => {
          const conta = banco.contas[id];
          if (conta === "erro" || !conta) {
            return Promise.resolve({ data: { user: null }, error: { message: "x" } });
          }
          return Promise.resolve({ data: { user: conta }, error: null });
        },
      },
    },
  },
}));

import { contatosDosMembros } from "@/lib/loja/membros-da-loja.functions";

const LOJA = "11111111-1111-4111-8111-111111111111";
const OUTRA = "22222222-2222-4222-8222-222222222222";

const chamar = () =>
  (contatosDosMembros as unknown as (a: unknown) => Promise<Record<string, unknown>>)({
    data: { shopId: LOJA },
    context: {
      userId: "eu",
      supabase: { rpc: () => Promise.resolve({ data: banco.dono, error: null }) },
    },
  });

beforeEach(() => {
  banco.tabelas = {
    shop_members: [
      { shop_id: LOJA, user_id: "u1", role: "reception" },
      { shop_id: LOJA, user_id: "u2", role: "professional" },
      { shop_id: OUTRA, user_id: "u-de-fora", role: "admin" },
    ],
    profiles: [
      { id: "u1", full_name: "Ana Souza" },
      { id: "u-de-fora", full_name: "Pessoa de Outra Loja" },
    ],
  };
  banco.leituras = [];
  banco.dono = true;
  banco.erroPerfis = false;
  banco.contas = {
    u1: {
      id: "u1",
      email: "ana@loja.com",
      phone: "",
      user_metadata: { full_name: "Ana do Cadastro" },
      app_metadata: { provider: "email" },
      encrypted_password: "segredo",
      last_sign_in_at: "2026-12-01T00:00:00Z",
    },
    u2: { id: "u2", email: "beto@loja.com", phone: "5561999990000", user_metadata: {} },
    "u-de-fora": { id: "u-de-fora", email: "fora@outra.com", user_metadata: {} },
  };
});

describe("contatosDosMembros", () => {
  it("quem não é dono nem administrador: permitido false e NENHUMA leitura privilegiada", async () => {
    banco.dono = false;
    const r = await chamar();
    expect(r).toEqual({ permitido: false, pessoas: {} });
    expect(banco.leituras).toEqual([]);
  });

  it("só membros da loja informada: o de outra loja nunca aparece", async () => {
    const r = (await chamar()) as { permitido: boolean; pessoas: Record<string, unknown> };
    expect(r.permitido).toBe(true);
    expect(Object.keys(r.pessoas).sort()).toEqual(["u1", "u2"]);
    expect(JSON.stringify(r)).not.toContain("fora@outra.com");
    expect(JSON.stringify(r)).not.toContain("Outra Loja");
  });

  it("cada pessoa traz só nome, e-mail e telefone (nada de senha, metadados ou login)", async () => {
    const r = (await chamar()) as { pessoas: Record<string, Record<string, unknown>> };
    expect(r.pessoas.u1).toEqual({ nome: "Ana Souza", email: "ana@loja.com", telefone: null });
    expect(r.pessoas.u2).toEqual({ nome: null, email: "beto@loja.com", telefone: "5561999990000" });
    const texto = JSON.stringify(r);
    for (const proibido of ["segredo", "encrypted_password", "app_metadata", "last_sign_in_at"]) {
      expect(texto).not.toContain(proibido);
    }
  });

  it("sem perfil, usa o nome do cadastro da conta", async () => {
    banco.tabelas.profiles = [];
    const r = (await chamar()) as { pessoas: Record<string, Record<string, unknown>> };
    expect(r.pessoas.u1!.nome).toBe("Ana do Cadastro");
  });

  it("conta que não pôde ser lida fica de fora (não vira pessoa vazia)", async () => {
    banco.contas.u2 = "erro";
    const r = (await chamar()) as { pessoas: Record<string, unknown> };
    expect(Object.keys(r.pessoas)).toEqual(["u1"]);
  });

  it("falha ao ler os perfis não derruba: cai para o nome do cadastro", async () => {
    banco.erroPerfis = true;
    const r = (await chamar()) as { pessoas: Record<string, Record<string, unknown>> };
    expect(r.pessoas.u1!.nome).toBe("Ana do Cadastro");
  });
});
