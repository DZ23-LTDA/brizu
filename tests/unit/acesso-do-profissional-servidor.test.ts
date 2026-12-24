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
  dono: true,
  gere: false,
  donoPrimario: true,
  proximoId: 1,
  depoisDoUpdate: null as null | (() => void),
  /** a N-ésima leitura (select) da tabela falha: "tabela:N" */
  falhaNaLeitura: null as null | string,
  leituras: {} as Record<string, number>,
  /** o N-ésimo update da tabela falha: "tabela:N" */
  falhaNoUpdate: null as null | string,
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
  let operacao: "select" | "insert" | "update" | "delete" = "select";
  let dado: Linha = {};
  const casa = (l: Linha) =>
    filtros.every(([c, v]) =>
      typeof v === "string" && v.startsWith("!")
        ? String(l[c]) !== v.slice(1)
        : (l[c] ?? null) === v,
    );
  const linhas = () => (banco.tabelas[nome] ??= []);
  const falhou = () => {
    if (operacao === "update") {
      banco.updates[nome] = (banco.updates[nome] ?? 0) + 1;
      return banco.falhaNoUpdate === `${nome}:${banco.updates[nome]}`;
    }
    if (operacao !== "select") return false;
    banco.leituras[nome] = (banco.leituras[nome] ?? 0) + 1;
    return banco.falhaNaLeitura === `${nome}:${banco.leituras[nome]}`;
  };
  const executar = () => {
    if (operacao === "insert") {
      banco.escritas.push(`insert:${nome}`);
      linhas().push({ id: `id-${banco.proximoId++}`, created_at: "2026-12-20T10:00:00Z", ...dado });
      return [dado];
    }
    const alvo = linhas().filter(casa);
    if (operacao === "select") return alvo.map((l) => ({ ...l })); // cópia, como o banco devolve
    if (operacao === "update") {
      banco.escritas.push(`update:${nome}`);
      alvo.forEach((l) => Object.assign(l, dado));
      banco.depoisDoUpdate?.();
    }
    if (operacao === "delete") {
      banco.escritas.push(`delete:${nome}`);
      banco.tabelas[nome] = linhas().filter((l) => !casa(l));
    }
    return alvo;
  };
  const b: Record<string, unknown> = {};
  b.select = () => b;
  b.eq = (c: string, v: unknown) => (filtros.push([c, v]), b);
  b.is = (c: string, v: unknown) => (filtros.push([c, v]), b);
  b.neq = (c: string, v: unknown) => (filtros.push([c, `!${String(v)}`]), b);
  b.limit = () => b;
  b.insert = (d: Linha) => ((operacao = "insert"), (dado = d), b);
  b.update = (d: Linha) => ((operacao = "update"), (dado = d), b);
  b.delete = () => ((operacao = "delete"), b);
  b.maybeSingle = () =>
    falhou()
      ? Promise.resolve({ data: null, error: { message: "boom" } })
      : Promise.resolve({ data: executar()[0] ?? null, error: null });
  b.then = (ok: (r: unknown) => unknown, ko?: (e: unknown) => unknown) =>
    (falhou()
      ? Promise.resolve({ data: null, error: { message: "boom" } })
      : Promise.resolve({ data: executar(), error: null })
    ).then(ok, ko);
  return b;
}

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (nome: string) => tabela(nome),
    auth: {
      admin: {
        listUsers: () => Promise.resolve({ data: { users: banco.contas }, error: null }),
        getUserById: (id: string) =>
          Promise.resolve({
            data: { user: banco.contas.find((c) => c.id === id) ?? null },
            error: null,
          }),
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
  banco.dono = true;
  banco.gere = false;
  banco.donoPrimario = true;
  banco.proximoId = 1;
  banco.depoisDoUpdate = null;
  banco.falhaNaLeitura = null;
  banco.leituras = {};
  banco.falhaNoUpdate = null;
  banco.updates = {};
});

describe("convidarProfissional", () => {
  it("quem não é dono nem administrador recebe recusa e nada é gravado", async () => {
    banco.dono = false;
    await expect(
      chamar(convidarProfissional, { shopId: LOJA, professionalId: PRO, email: "ana@x.com" }),
    ).rejects.toThrow(/forbidden/);
    expect(banco.escritas).toEqual([]);
    expect(banco.convites).toEqual([]);
  });

  it("gerente também não convida (só lê o estado)", async () => {
    banco.dono = false;
    banco.gere = true;
    await expect(
      chamar(convidarProfissional, { shopId: LOJA, professionalId: PRO, email: "ana@x.com" }),
    ).rejects.toThrow(/forbidden/);
    expect(banco.escritas).toEqual([]);
  });

  it("e-mail novo: convida, vira membro 'professional' e liga a conta à ficha", async () => {
    const r = await chamar<{ ok: boolean; estado: string }>(convidarProfissional, {
      shopId: LOJA,
      professionalId: PRO,
      email: "Ana@X.com",
    });
    expect(r).toEqual({ ok: true, estado: "convite-enviado" });
    expect(banco.convites).toEqual(["ana@x.com"]);
    expect(banco.tabelas.shop_members).toMatchObject([{ shop_id: LOJA, role: "professional" }]);
    expect(banco.tabelas.professionals![0]!.user_id).toBe("conta-1");
  });

  it("e-mail que já tem conta: mesma resposta, sem novo convite e sem revelar nada", async () => {
    banco.contas.push({
      id: "conta-x",
      email: "ana@x.com",
      last_sign_in_at: "2026-11-01T00:00:00Z",
    });
    const r = await chamar<{ ok: boolean; estado: string }>(convidarProfissional, {
      shopId: LOJA,
      professionalId: PRO,
      email: "ana@x.com",
    });
    expect(r).toEqual({ ok: true, estado: "convite-enviado" });
    expect(banco.convites).toEqual([]);
    expect(banco.tabelas.professionals![0]!.user_id).toBe("conta-x");
  });

  it("quem já é membro com outro papel (admin) mantém o papel: convidar nunca rebaixa", async () => {
    banco.contas.push({ id: "conta-adm", email: "adm@x.com", last_sign_in_at: null });
    banco.tabelas.shop_members = [{ id: "m1", shop_id: LOJA, user_id: "conta-adm", role: "admin" }];
    await chamar(convidarProfissional, { shopId: LOJA, professionalId: PRO, email: "adm@x.com" });
    expect(banco.tabelas.shop_members).toEqual([
      { id: "m1", shop_id: LOJA, user_id: "conta-adm", role: "admin" },
    ]);
    expect(banco.escritas).not.toContain("insert:shop_members");
    expect(banco.tabelas.professionals![0]!.user_id).toBe("conta-adm");
  });

  it("ninguém liga a própria conta a um profissional", async () => {
    banco.contas.push({ id: EU, email: "eu@x.com", last_sign_in_at: null });
    await expect(
      chamar(convidarProfissional, { shopId: LOJA, professionalId: PRO, email: "eu@x.com" }),
    ).rejects.toThrow(/própria conta/);
    expect(banco.escritas).toEqual([]);
  });

  it("conta já ligada a outro profissional da loja: recusa, sem criar membro", async () => {
    banco.contas.push({ id: "conta-1", email: "a@x.com", last_sign_in_at: null });
    banco.tabelas.professionals![1]!.user_id = "conta-1";
    await expect(
      chamar(convidarProfissional, { shopId: LOJA, professionalId: PRO, email: "a@x.com" }),
    ).rejects.toThrow(/outro profissional/);
    expect(banco.escritas).toEqual([]);
  });

  it("profissional de OUTRA loja nunca é ligado", async () => {
    await expect(
      chamar(convidarProfissional, { shopId: OUTRA_LOJA, professionalId: PRO, email: "a@x.com" }),
    ).rejects.toThrow(/não encontrado/);
    expect(banco.escritas).toEqual([]);
    expect(banco.convites).toEqual([]);
  });

  it("corrida: outra chamada liga a mesma conta a outra ficha no meio do caminho: desfaz a própria ligação", async () => {
    banco.contas.push({ id: "conta-x", email: "ana@x.com", last_sign_in_at: null });
    // depois da gravação desta chamada, uma chamada concorrente grava a mesma conta na outra ficha
    banco.depoisDoUpdate = () => {
      banco.depoisDoUpdate = null;
      banco.tabelas.professionals![1]!.user_id = "conta-x";
    };
    await expect(
      chamar(convidarProfissional, { shopId: LOJA, professionalId: PRO, email: "ana@x.com" }),
    ).rejects.toThrow(/outro profissional/);
    expect(banco.tabelas.professionals![0]!.user_id).toBeNull();
  });

  it("não conseguiu conferir a unicidade depois de gravar: falha fechada, desfaz a ligação e o membro criado", async () => {
    banco.contas.push({ id: "conta-x", email: "ana@x.com", last_sign_in_at: null });
    // professionals: 1ª leitura = ficha (profissionalDaLoja), 2ª = "já ligada?", 3ª = conferência final
    banco.falhaNaLeitura = "professionals:3";
    await expect(
      chamar(convidarProfissional, { shopId: LOJA, professionalId: PRO, email: "ana@x.com" }),
    ).rejects.toThrow(/Não foi possível ligar/);
    expect(banco.tabelas.professionals![0]!.user_id).toBeNull();
    expect(banco.tabelas.shop_members).toEqual([]);
  });

  it("corrida e o desfazer também falha: erro de inconsistência (falha fechada), nunca só o erro original", async () => {
    banco.contas.push({ id: "conta-x", email: "ana@x.com", last_sign_in_at: null });
    banco.depoisDoUpdate = () => {
      banco.depoisDoUpdate = null;
      banco.tabelas.professionals![1]!.user_id = "conta-x";
    };
    banco.falhaNoUpdate = "professionals:2"; // o 1º update liga; o 2º é o desfazer
    await expect(
      chamar(convidarProfissional, { shopId: LOJA, professionalId: PRO, email: "ana@x.com" }),
    ).rejects.toThrow(/com segurança/);
  });

  it("ficha que já tem acesso: pede revogar antes", async () => {
    banco.tabelas.professionals![0]!.user_id = "alguem";
    await expect(
      chamar(convidarProfissional, { shopId: LOJA, professionalId: PRO, email: "a@x.com" }),
    ).rejects.toThrow(/já tem um acesso/);
    expect(banco.convites).toEqual([]);
  });
});

describe("revogarAcessoDoProfissional", () => {
  const ligar = (papel: string) => {
    banco.tabelas.professionals![0]!.user_id = "conta-1";
    banco.tabelas.shop_members = [{ id: "m1", shop_id: LOJA, user_id: "conta-1", role: papel }];
  };

  it("quem não é dono nem administrador recebe recusa", async () => {
    ligar("professional");
    banco.dono = false;
    await expect(
      chamar(revogarAcessoDoProfissional, { shopId: LOJA, professionalId: PRO }),
    ).rejects.toThrow(/forbidden/);
    expect(banco.tabelas.professionals![0]!.user_id).toBe("conta-1");
  });

  it("leitura que falha antes de revogar: nada é solto nem removido", async () => {
    ligar("professional");
    banco.falhaNaLeitura = "shop_members:1";
    await expect(
      chamar(revogarAcessoDoProfissional, { shopId: LOJA, professionalId: PRO }),
    ).rejects.toThrow(/Não foi possível revogar/);
    expect(banco.tabelas.professionals![0]!.user_id).toBe("conta-1");
    expect(banco.tabelas.shop_members).toHaveLength(1);
  });

  it("papel só 'professional': solta o vínculo e remove o membro", async () => {
    ligar("professional");
    const r = await chamar<{ removeuDaEmpresa: boolean }>(revogarAcessoDoProfissional, {
      shopId: LOJA,
      professionalId: PRO,
    });
    expect(r.removeuDaEmpresa).toBe(true);
    expect(banco.tabelas.professionals![0]!.user_id).toBeNull();
    expect(banco.tabelas.shop_members).toEqual([]);
  });

  it("também é admin: só solta o vínculo, o membro continua", async () => {
    ligar("admin");
    const r = await chamar<{ removeuDaEmpresa: boolean }>(revogarAcessoDoProfissional, {
      shopId: LOJA,
      professionalId: PRO,
    });
    expect(r.removeuDaEmpresa).toBe(false);
    expect(banco.tabelas.professionals![0]!.user_id).toBeNull();
    expect(banco.tabelas.shop_members).toHaveLength(1);
  });

  it("a mesma conta em outra ficha da loja: o membro continua", async () => {
    ligar("professional");
    banco.tabelas.professionals![1]!.user_id = "conta-1";
    const r = await chamar<{ removeuDaEmpresa: boolean }>(revogarAcessoDoProfissional, {
      shopId: LOJA,
      professionalId: PRO,
    });
    expect(r.removeuDaEmpresa).toBe(false);
    expect(banco.tabelas.shop_members).toHaveLength(1);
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
