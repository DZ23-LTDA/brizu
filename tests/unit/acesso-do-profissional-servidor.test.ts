/**
 * Acesso do profissional (servidor): só dono e administrador convidam, reenviam e revogam; o gerente só lê o
 * estado; ninguém liga a própria conta nem uma conta de outra loja ou já ligada a outro profissional; convidar
 * nunca troca o papel de quem já é membro; revogar só remove o membro que era APENAS profissional.
 * Também prova o conserto do inviteShopMember (que sobrescrevia o papel de quem já era membro).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Linha = Record<string, unknown>;
const banco = vi.hoisted(() => ({
  tabelas: {} as Record<string, Linha[]>,
  escritas: [] as string[],
  contas: [] as Array<{ id: string; email: string; last_sign_in_at: string | null }>,
  convites: [] as string[],
  apagadas: [] as string[],
  dono: true,
  gere: false,
  donoPrimario: true,
  proximoId: 1,
  rpcs: [] as Array<{ nome: string; args: unknown }>,
  rpcDados: { soltou: true, removeu_membro: true } as unknown,
  rpcErro: false,
  ligarErro: null as null | { code: string; message: string },
  rpcCodigo: "",
  updates: {} as Record<string, number>,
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

function tabela(nome: string) {
  type Filtro = [string, unknown];
  const filtros: Filtro[] = [];
  const casa = (l: Linha) =>
    filtros.every(([c, v]) =>
      typeof v === "string" && v.startsWith("!")
        ? String(l[c]) !== v.slice(1)
        : (l[c] ?? null) === v,
    );
  const linhas = () => (banco.tabelas[nome] ??= []);
  // as funções do servidor só LEEM por aqui; convidar e revogar passam pelas funções do banco (rpc)
  const executar = () =>
    linhas()
      .filter(casa)
      .map((l) => ({ ...l })); // cópia, como o banco devolve
  const b: Record<string, unknown> = {};
  b.select = () => b;
  b.eq = (c: string, v: unknown) => (filtros.push([c, v]), b);
  b.is = (c: string, v: unknown) => (filtros.push([c, v]), b);
  b.neq = (c: string, v: unknown) => (filtros.push([c, `!${String(v)}`]), b);
  b.limit = () => b;
  // o inviteShopMember grava o membro direto (insert): só ele escreve por aqui
  b.insert = (d: Linha) => {
    banco.escritas.push(`insert:${nome}`);
    linhas().push({ id: `id-${banco.proximoId++}`, created_at: "2026-12-20T10:00:00Z", ...d });
    return Promise.resolve({ data: null, error: null });
  };
  b.maybeSingle = () => Promise.resolve({ data: executar()[0] ?? null, error: null });
  b.then = (ok: (r: unknown) => unknown, ko?: (e: unknown) => unknown) =>
    Promise.resolve({ data: executar(), error: null }).then(ok, ko);
  return b;
}

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (nome: string) => tabela(nome),
    rpc: (nome: string, args: unknown) => {
      banco.rpcs.push({ nome, args });
      if (nome === "brizu_conta_por_email") {
        const e = String((args as { _email: string })._email)
          .trim()
          .toLowerCase();
        const c = banco.contas.find((x) => (x.email ?? "").toLowerCase() === e);
        return Promise.resolve({ data: c?.id ?? null, error: null });
      }
      if (nome === "ligar_conta_ao_profissional") {
        return Promise.resolve(
          banco.ligarErro
            ? { data: null, error: banco.ligarErro }
            : { data: { membro_criado: true }, error: null },
        );
      }
      return Promise.resolve(
        banco.rpcErro
          ? { data: null, error: { message: "boom", code: banco.rpcCodigo } }
          : { data: banco.rpcDados, error: null },
      );
    },
    auth: {
      admin: {
        listUsers: () => Promise.resolve({ data: { users: banco.contas }, error: null }),
        getUserById: (id: string) =>
          Promise.resolve({
            data: { user: banco.contas.find((c) => c.id === id) ?? null },
            error: null,
          }),
        deleteUser: (id: string) => {
          banco.apagadas.push(id);
          banco.contas = banco.contas.filter((c) => c.id !== id);
          return Promise.resolve({ data: null, error: null });
        },
        inviteUserByEmail: (email: string) => {
          banco.convites.push(email);
          const conta = { id: `conta-${banco.convites.length}`, email, last_sign_in_at: null };
          banco.contas.push(conta);
          return Promise.resolve({ data: { user: conta }, error: null });
        },
      },
    },
  },
}));

import {
  convidarProfissional,
  revogarAcessoDoProfissional,
  situacaoDoAcessoDoProfissional,
} from "@/lib/loja/acesso-do-profissional.functions";
import { inviteShopMember } from "@/lib/loja/shop-access.functions";

const LOJA = "11111111-1111-4111-8111-111111111111";
const OUTRA_LOJA = "22222222-2222-4222-8222-222222222222";
const PRO = "33333333-3333-4333-8333-333333333333";
const PRO2 = "44444444-4444-4444-8444-444444444444";
const EU = "55555555-5555-4555-8555-555555555555";

const contexto = () => ({
  userId: EU,
  supabase: {
    rpc: (nome: string) =>
      Promise.resolve({
        data:
          nome === "is_shop_owner"
            ? banco.dono
            : nome === "can_manage_inventory"
              ? banco.gere
              : nome === "is_shop_primary_owner"
                ? banco.donoPrimario
                : null,
        error: null,
      }),
  },
});
const chamar = <T>(fn: unknown, data: unknown): Promise<T> =>
  (fn as (a: unknown) => Promise<T>)({ data, context: contexto() });

beforeEach(() => {
  banco.tabelas = {
    professionals: [
      { id: PRO, shop_id: LOJA, name: "Ana", active: true, user_id: null },
      { id: PRO2, shop_id: LOJA, name: "Beto", active: true, user_id: null },
    ],
    shop_members: [],
  };
  banco.escritas = [];
  banco.contas = [];
  banco.convites = [];
  banco.apagadas = [];
  banco.dono = true;
  banco.gere = false;
  banco.donoPrimario = true;
  banco.rpcs = [];
  banco.proximoId = 1;
  banco.rpcDados = { soltou: true, removeu_membro: true };
  banco.rpcErro = false;
  banco.ligarErro = null;
  banco.rpcCodigo = "";
});

describe("convidarProfissional", () => {
  const convidar = (email = "ana@x.com", professionalId = PRO, shopId = LOJA) =>
    chamar<{ ok: boolean; estado: string }>(convidarProfissional, {
      shopId,
      professionalId,
      email,
    });
  const ligacoes = () => banco.rpcs.filter((r) => r.nome === "ligar_conta_ao_profissional");

  it("quem não é dono nem administrador recebe recusa: nada é convidado nem ligado", async () => {
    banco.dono = false;
    await expect(convidar()).rejects.toThrow(/forbidden/);
    expect(banco.convites).toEqual([]);
    expect(ligacoes()).toEqual([]);
  });

  it("gerente também não convida (só lê o estado)", async () => {
    banco.dono = false;
    banco.gere = true;
    await expect(convidar()).rejects.toThrow(/forbidden/);
    expect(ligacoes()).toEqual([]);
  });

  it("e-mail novo: convida a conta e liga pela função transacional do banco, com o ator", async () => {
    const r = await convidar("Ana@X.com");
    expect(r).toEqual({ ok: true, estado: "convite-enviado" });
    expect(banco.convites).toEqual(["ana@x.com"]);
    expect(ligacoes()).toEqual([
      {
        nome: "ligar_conta_ao_profissional",
        args: { _shop_id: LOJA, _professional_id: PRO, _user_id: "conta-1", _ator: EU },
      },
    ]);
  });

  it("e-mail que já tem conta: mesma resposta, sem novo convite e sem revelar nada", async () => {
    banco.contas.push({
      id: "conta-x",
      email: "ana@x.com",
      last_sign_in_at: "2026-11-01T00:00:00Z",
    });
    const r = await convidar();
    expect(r).toEqual({ ok: true, estado: "convite-enviado" });
    expect(banco.convites).toEqual([]);
    expect(ligacoes()[0]!.args).toMatchObject({ _user_id: "conta-x" });
  });

  it("ninguém liga a própria conta a um profissional (o banco também recusa)", async () => {
    banco.contas.push({ id: EU, email: "eu@x.com", last_sign_in_at: null });
    await expect(convidar("eu@x.com")).rejects.toThrow(/própria conta/);
    expect(ligacoes()).toEqual([]);
  });

  it("profissional de OUTRA loja nunca é ligado", async () => {
    await expect(convidar("a@x.com", PRO, OUTRA_LOJA)).rejects.toThrow(/não encontrado/);
    expect(banco.convites).toEqual([]);
    expect(ligacoes()).toEqual([]);
  });

  it("ficha que já tem acesso: pede revogar antes, sem convidar", async () => {
    banco.tabelas.professionals![0]!.user_id = "alguem";
    await expect(convidar("a@x.com")).rejects.toThrow(/já tem um acesso/);
    expect(banco.convites).toEqual([]);
    expect(ligacoes()).toEqual([]);
  });

  it("o banco recusa (23505): a conta já está em outra ficha, mensagem da tela", async () => {
    banco.contas.push({ id: "conta-x", email: "ana@x.com", last_sign_in_at: null });
    banco.ligarErro = { code: "23505", message: "conta_ja_ligada" };
    await expect(convidar()).rejects.toThrow(/outro profissional/);
  });

  it("a ligação falha: a conta nova FICA (não se apaga conta global que outra loja pode ter usado)", async () => {
    banco.ligarErro = { code: "23505", message: "conta_ja_ligada" };
    await expect(convidar("nova@x.com")).rejects.toThrow(/outro profissional/);
    expect(banco.apagadas).toEqual([]);
    expect(banco.contas.map((c) => c.email)).toContain("nova@x.com");
  });

  it("a ficha ganhou uma conta no meio (55000): pede revogar antes", async () => {
    banco.contas.push({ id: "conta-x", email: "ana@x.com", last_sign_in_at: null });
    banco.ligarErro = { code: "55000", message: "ficha_ja_tem_conta" };
    await expect(convidar()).rejects.toThrow(/já tem um acesso/);
  });

  it("qualquer outro erro do banco vira a frase genérica, sem vazar o texto técnico", async () => {
    banco.contas.push({ id: "conta-x", email: "ana@x.com", last_sign_in_at: null });
    banco.ligarErro = { code: "XX000", message: "detalhe interno do banco" };
    await expect(convidar()).rejects.toThrow("Não foi possível ligar a conta ao profissional.");
  });
});

describe("revogarAcessoDoProfissional", () => {
  it("quem não é dono nem administrador recebe recusa e o banco nem é chamado", async () => {
    banco.tabelas.professionals![0]!.user_id = "conta-1";
    banco.dono = false;
    await expect(
      chamar(revogarAcessoDoProfissional, { shopId: LOJA, professionalId: PRO }),
    ).rejects.toThrow(/forbidden/);
    expect(banco.rpcs).toEqual([]);
  });

  it("gerente também não revoga", async () => {
    banco.tabelas.professionals![0]!.user_id = "conta-1";
    banco.dono = false;
    banco.gere = true;
    await expect(
      chamar(revogarAcessoDoProfissional, { shopId: LOJA, professionalId: PRO }),
    ).rejects.toThrow(/forbidden/);
    expect(banco.rpcs).toEqual([]);
  });

  it("revoga pela função transacional do banco, com a loja e a ficha pedidas", async () => {
    banco.tabelas.professionals![0]!.user_id = "conta-1";
    const r = await chamar<{ removeuDaEmpresa: boolean }>(revogarAcessoDoProfissional, {
      shopId: LOJA,
      professionalId: PRO,
    });
    expect(banco.rpcs).toEqual([
      {
        nome: "revogar_acesso_do_profissional",
        args: { _shop_id: LOJA, _professional_id: PRO, _conta_esperada: "conta-1", _ator: EU },
      },
    ]);
    expect(r.removeuDaEmpresa).toBe(true);
  });

  it("quem também é admin: o banco só solta e a tela fica sabendo", async () => {
    banco.tabelas.professionals![0]!.user_id = "conta-1";
    banco.rpcDados = { soltou: true, removeu_membro: false };
    const r = await chamar<{ removeuDaEmpresa: boolean }>(revogarAcessoDoProfissional, {
      shopId: LOJA,
      professionalId: PRO,
    });
    expect(r.removeuDaEmpresa).toBe(false);
  });

  it("a ficha trocou de conta no meio (40001): a tela é avisada para atualizar", async () => {
    banco.tabelas.professionals![0]!.user_id = "conta-1";
    banco.rpcErro = true;
    banco.rpcCodigo = "40001";
    await expect(
      chamar(revogarAcessoDoProfissional, { shopId: LOJA, professionalId: PRO }),
    ).rejects.toThrow(/mudou enquanto você revogava/);
  });

  it("erro do banco: falha com a frase da tela, sem inventar sucesso", async () => {
    banco.tabelas.professionals![0]!.user_id = "conta-1";
    banco.rpcErro = true;
    await expect(
      chamar(revogarAcessoDoProfissional, { shopId: LOJA, professionalId: PRO }),
    ).rejects.toThrow(/Não foi possível revogar/);
  });

  it("ficha sem conta: nada a revogar e o banco nem é chamado", async () => {
    const r = await chamar<{ removeuDaEmpresa: boolean }>(revogarAcessoDoProfissional, {
      shopId: LOJA,
      professionalId: PRO,
    });
    expect(r.removeuDaEmpresa).toBe(false);
    expect(banco.rpcs).toEqual([]);
  });
});

describe("situacaoDoAcessoDoProfissional", () => {
  const ligarConta = (login: string | null) => {
    banco.contas.push({ id: "conta-1", email: "ana@x.com", last_sign_in_at: login });
    banco.tabelas.professionals![0]!.user_id = "conta-1";
    banco.tabelas.shop_members = [
      {
        id: "m1",
        shop_id: LOJA,
        user_id: "conta-1",
        role: "professional",
        created_at: "2026-12-10T10:00:00Z",
      },
    ];
  };

  it("dono vê o estado e o e-mail; gerente vê o estado SEM o e-mail e sem poder agir", async () => {
    ligarConta("2026-12-11T10:00:00Z");
    const dono = await chamar<{ estado: string; email: string | null; podeAgir: boolean }>(
      situacaoDoAcessoDoProfissional,
      { shopId: LOJA, professionalId: PRO },
    );
    expect(dono).toEqual({ estado: "com-acesso", email: "ana@x.com", podeAgir: true });
    banco.dono = false;
    banco.gere = true;
    const gerente = await chamar<{ estado: string; email: string | null; podeAgir: boolean }>(
      situacaoDoAcessoDoProfissional,
      { shopId: LOJA, professionalId: PRO },
    );
    expect(gerente).toEqual({ estado: "com-acesso", email: null, podeAgir: false });
  });

  it("recepção ou profissional não leem nada", async () => {
    ligarConta(null);
    banco.dono = false;
    banco.gere = false;
    await expect(
      chamar(situacaoDoAcessoDoProfissional, { shopId: LOJA, professionalId: PRO }),
    ).rejects.toThrow(/forbidden/);
  });

  it("sem conta ligada: sem acesso", async () => {
    const r = await chamar<{ estado: string }>(situacaoDoAcessoDoProfissional, {
      shopId: LOJA,
      professionalId: PRO,
    });
    expect(r.estado).toBe("sem-acesso");
  });
});

describe("inviteShopMember: convidar nunca troca o papel de quem já é membro", () => {
  it("administrador convidado de novo como 'professional' continua administrador, sem nenhuma escrita", async () => {
    banco.contas.push({ id: "conta-adm", email: "adm@x.com", last_sign_in_at: null });
    banco.tabelas.shop_members = [{ id: "m1", shop_id: LOJA, user_id: "conta-adm", role: "admin" }];
    const r = await chamar<{ status: string; role?: string }>(inviteShopMember, {
      shopId: LOJA,
      email: "adm@x.com",
      role: "professional",
      fullName: "Outro Nome",
    });
    expect(r).toMatchObject({ status: "already_member", role: "admin" });
    expect(banco.tabelas.shop_members).toEqual([
      { id: "m1", shop_id: LOJA, user_id: "conta-adm", role: "admin" },
    ]);
    expect(banco.escritas).toEqual([]);
  });

  it("pessoa nova: continua sendo convidada e entra com o papel pedido", async () => {
    const r = await chamar<{ status: string }>(inviteShopMember, {
      shopId: LOJA,
      email: "novo@x.com",
      role: "reception",
    });
    expect(r.status).toBe("invited");
    expect(banco.tabelas.shop_members).toMatchObject([{ role: "reception" }]);
  });
});
