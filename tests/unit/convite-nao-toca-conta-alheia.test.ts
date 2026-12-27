/**
 * Convidar para a equipe não toca na conta da pessoa convidada nem conta se ela existe (migração 20261124003370).
 * Antes, convidar um e-mail que já tinha conta trocava o nome do perfil dela, punha a conta na equipe sem aceite e
 * respondia "added" em vez de "invited". O banco simulado aqui GRAVA de verdade: o teste confere o que ficou, e não
 * quais funções foram chamadas, por isso serve também para o código anterior (onde falha).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Linha = Record<string, unknown>;
const banco = vi.hoisted(() => ({
  tabelas: {} as Record<string, Linha[]>,
  contas: [] as Array<{ id: string; email: string }>,
  emails: [] as string[],
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      middleware: () => b,
      validator: (v: (d: unknown) => unknown) => ((validar = v), b),
      handler:
        (h: (a: { data: unknown; context: unknown }) => unknown) =>
        async (a: { data: unknown; context: unknown }) =>
          h({ data: validar(a.data), context: a.context }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/conta/confirmacao", () => ({ requireConfirmacao: {} }));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: () => Promise.resolve({ allowed: true, count: 1, retryAfter: 0 }),
}));
vi.mock("@/lib/email/send.server", () => ({
  sendEmail: (e: { to: string }) => (banco.emails.push(e.to), Promise.resolve({ ok: true })),
}));

function tabela(nome: string) {
  const linhas = (banco.tabelas[nome] ??= []);
  const filtros: Array<[string, unknown]> = [];
  const achadas = () => linhas.filter((l) => filtros.every(([c, v]) => (l[c] ?? null) === v));
  let resposta = () => ({ data: achadas() as unknown, error: null });
  const b: Record<string, unknown> = {
    select: () => b,
    eq: (c: string, v: unknown) => (filtros.push([c, v]), b),
    is: (c: string, v: unknown) => (filtros.push([c, v]), b),
    limit: () => b,
    maybeSingle: () => Promise.resolve({ data: achadas()[0] ?? null, error: null }),
    insert: (l: Linha) => (linhas.push(l), (resposta = () => ({ data: null, error: null })), b),
    upsert: (l: Linha) => {
      const atual = linhas.find((x) => x.id === l.id);
      if (atual) Object.assign(atual, l);
      else linhas.push(l);
      resposta = () => ({ data: null, error: null });
      return b;
    },
    then: (ok: (r: unknown) => unknown) => Promise.resolve(resposta()).then(ok),
  };
  return b;
}
const contaDe = (email: unknown) => banco.contas.find((c) => c.email === email)?.id ?? null;

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: tabela,
    rpc: (nome: string, args: Record<string, string>) => {
      if (nome === "brizu_conta_por_email")
        return Promise.resolve({ data: contaDe(args._email), error: null });
      if (nome === "brizu_emitir_convite_de_equipe")
        return Promise.resolve({ data: { situacao: "emitido", convite_id: "c1" }, error: null });
      if (nome === "brizu_concluir_envio_do_convite")
        return Promise.resolve({ data: true, error: null });
      if (nome === "ligar_conta_ao_profissional")
        (banco.tabelas.shop_members ??= []).push({
          shop_id: args._shop_id,
          user_id: args._user_id,
        });
      return Promise.resolve({ data: null, error: null });
    },
    auth: {
      admin: {
        getUserById: (id: string) =>
          Promise.resolve({
            data: { user: banco.contas.find((c) => c.id === id) ?? null },
            error: null,
          }),
        // como o Auth: cria a conta na hora e manda o e-mail
        inviteUserByEmail: (email: string) => {
          const user = { id: `nova-${email}`, email };
          banco.contas.push(user);
          banco.emails.push(email);
          return Promise.resolve({ data: { user }, error: null });
        },
      },
    },
  },
}));

const { inviteShopMember } = await import("@/lib/loja/shop-access.functions");
const { convidarProfissional } = await import("@/lib/loja/acesso-do-profissional.functions");

const LOJA = "11111111-1111-4111-8111-111111111111";
const FICHA = "33333333-3333-4333-8333-333333333333";
const context = {
  userId: "dona-da-loja",
  supabase: { rpc: () => Promise.resolve({ data: true, error: null }) },
};
const chamar = (fn: unknown, data: unknown) =>
  (fn as (a: unknown) => Promise<unknown>)({ data, context });

const PORTAS: Array<[string, (email: string) => Promise<unknown>]> = [
  [
    "tela Acessos",
    (email) =>
      chamar(inviteShopMember, {
        shopId: LOJA,
        email,
        role: "reception",
        fullName: "Nome Digitado",
      }),
  ],
  [
    "ficha do profissional",
    (email) => chamar(convidarProfissional, { shopId: LOJA, professionalId: FICHA, email }),
  ],
];

beforeEach(() => {
  banco.contas = [{ id: "conta-alheia", email: "tem-conta@x.com" }];
  banco.emails = [];
  banco.tabelas = {
    profiles: [{ id: "conta-alheia", full_name: "Nome Verdadeiro" }],
    shop_members: [],
    shops: [{ id: LOJA, name: "Estúdio da Ana", owner_id: "dona-da-loja" }],
    professionals: [{ id: FICHA, shop_id: LOJA, name: "Ana", active: true, user_id: null }],
  };
});

describe.each(PORTAS)("convite pela %s", (_, convidar) => {
  it("ataque: trocar o nome de uma conta alheia. O perfil fica como estava e ela não entra na equipe", async () => {
    await convidar("tem-conta@x.com");
    expect(banco.tabelas.profiles).toEqual([{ id: "conta-alheia", full_name: "Nome Verdadeiro" }]);
    expect(banco.tabelas.shop_members).toEqual([]);
  });

  it("ataque: descobrir quem tem conta. Com e sem conta, a resposta é a mesma e sai um e-mail", async () => {
    const comConta = await convidar("tem-conta@x.com");
    const semConta = await convidar("sem-conta@x.com");
    expect(comConta).toEqual(semConta);
    expect(banco.emails).toEqual(["tem-conta@x.com", "sem-conta@x.com"]);
    // nenhuma conta nasce antes do aceite
    expect(banco.contas).toHaveLength(1);
  });
});
