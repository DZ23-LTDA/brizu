import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * G4 parte 3: pedido de remoção de estabelecimento não reivindicado. Sem conta,
 * limite por IP pseudonimizado, contato só com consentimento, recusas do banco
 * traduzidas, e a lista da plataforma só para super admin e sem o contato.
 */
const estado = vi.hoisted(() => ({
  permitido: true,
  chamadas: [] as Array<{ nome: string; args: Record<string, unknown> }>,
  erro: null as null | { code: string; message: string },
  chaves: [] as string[],
  superAdmin: true,
  linhas: [] as Array<Record<string, unknown>>,
  selecionado: "",
  ordens: [] as Array<{ coluna: string; opcoes: unknown }>,
  filtros: [] as unknown[][],
  limite: 0,
  perfis: [] as Array<Record<string, unknown>>,
  resposta: { id: "id", efeito: "removido" } as unknown,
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
        async (a: { data?: unknown } = {}) =>
          h({ data: validar(a.data), context: { userId: "u1" } }),
    };
    return b;
  },
}));
vi.mock("@tanstack/react-start/server", () => ({ getRequest: () => new Request("http://x") }));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/plataforma/platform-auth.server", () => ({
  assertSuperAdmin: async () => {
    if (!estado.superAdmin) throw new Error("Acesso restrito à plataforma.");
  },
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async (chave: string) => {
    estado.chaves.push(chave);
    return { allowed: estado.permitido };
  },
  getClientIp: () => "1.2.3.4",
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async (nome: string, args: Record<string, unknown>) => {
      estado.chamadas.push({ nome, args });
      return { data: estado.erro ? null : estado.resposta, error: estado.erro };
    },
    from: () => {
      const q = {
        select: (cols: string) => {
          estado.selecionado = cols;
          return q;
        },
        order: (coluna: string, opcoes: unknown) => {
          estado.ordens.push({ coluna, opcoes });
          return q;
        },
        is: (...a: unknown[]) => {
          estado.filtros.push(["is", ...a]);
          return q;
        },
        not: (...a: unknown[]) => {
          estado.filtros.push(["not", ...a]);
          return q;
        },
        or: (...a: unknown[]) => {
          estado.filtros.push(["or", ...a]);
          return q;
        },
        limit: async (n: number) => {
          estado.limite = n;
          return { data: estado.linhas, error: null };
        },
      };
      return q;
    },
  },
}));
// cliente público da vitrine: aplica de verdade os filtros pedidos sobre
// estado.perfis, para provar que a escolha do perfil acontece na consulta
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => {
      let linhas = [...estado.perfis];
      const q = {
        select: () => q,
        eq: (col: string, v: unknown) => {
          linhas = linhas.filter((l) => l[col] === v);
          return q;
        },
        not: (col: string, op: string, v: unknown) => {
          if (op !== "is" || v !== null) throw new Error("filtro inesperado");
          linhas = linhas.filter((l) => l[col] != null);
          return q;
        },
        limit: async (n: number) => ({ data: linhas.slice(0, n), error: null }),
      };
      return q;
    },
  },
}));

const { esquemaDaRemocao, RETENCAO_CONTATO_REMOCAO_MESES } =
  await import("@/lib/marketplace/remocao");
const {
  pedirRemocaoDoCatalogo,
  platformListarPedidosDeRemocao,
  platformResolverPedidoDeRemocao,
  chaveDoLimite,
  perfilParaRemocao,
} = await import("@/lib/marketplace/remocao.functions");
const resolver = platformResolverPedidoDeRemocao as unknown as (a: {
  data: unknown;
}) => Promise<Record<string, unknown>>;
process.env.OTP_HMAC_SECRET ??= "segredo-de-teste";
const pedir = pedirRemocaoDoCatalogo as unknown as (a: {
  data: unknown;
}) => Promise<Record<string, unknown>>;
const listarPagina = platformListarPedidosDeRemocao as unknown as (a: {
  data: unknown;
}) => Promise<{ pedidos: Array<Record<string, unknown>>; proxima: unknown }>;
const listar = async () =>
  (await listarPagina({ data: { filtro: "abertos", depoisDe: null } })).pedidos;

const base = {
  slug: "barbearia-do-ze-centro",
  motivo: null as string | null,
  contato: null as string | null,
  consentimento: false,
};

beforeEach(() => {
  estado.permitido = true;
  estado.chamadas = [];
  estado.erro = null;
  estado.chaves = [];
  estado.superAdmin = true;
  estado.linhas = [];
  estado.selecionado = "";
  estado.ordens = [];
  estado.filtros = [];
  estado.limite = 0;
  estado.perfis = [];
  estado.resposta = { id: "id", efeito: "removido" };
});

describe("perfil da página /remover", () => {
  const reivindicado = {
    slug: "barbearia-do-ze",
    name: "Barbearia do Zé (dono)",
    claim_state: "CLAIMED",
    pre_registration_id: null,
  };
  const naoReivindicado = {
    slug: "barbearia-do-ze",
    name: "Barbearia do Zé",
    claim_state: "UNCLAIMED",
    pre_registration_id: "pre-1",
  };

  it("slug repetido: mostra o não reivindicado, nunca o do dono", async () => {
    estado.perfis = [reivindicado, naoReivindicado];
    expect(await perfilParaRemocao({ data: { slug: "barbearia-do-ze" } })).toEqual({
      slug: "barbearia-do-ze",
      name: "Barbearia do Zé",
    });
  });

  it("só o reivindicado, ou nenhum: não há página", async () => {
    estado.perfis = [reivindicado];
    expect(await perfilParaRemocao({ data: { slug: "barbearia-do-ze" } })).toBeNull();
    estado.perfis = [];
    expect(await perfilParaRemocao({ data: { slug: "barbearia-do-ze" } })).toBeNull();
  });

  it("slug fora do formato é recusado antes de consultar", async () => {
    await expect(perfilParaRemocao({ data: { slug: "Barbearia do Zé" } })).rejects.toThrow();
    await expect(perfilParaRemocao({ data: { slug: "a", extra: 1 } })).rejects.toThrow();
  });
});

describe("entrada do formulário", () => {
  it("recusa slug fora do formato, motivo longo e campos a mais", () => {
    expect(() => esquemaDaRemocao.parse({ ...base, slug: "Barbearia do Zé" })).toThrow();
    expect(() => esquemaDaRemocao.parse({ ...base, slug: "" })).toThrow();
    expect(() => esquemaDaRemocao.parse({ ...base, motivo: "x".repeat(501) })).toThrow();
    expect(() => esquemaDaRemocao.parse({ ...base, ip: "1.2.3.4" })).toThrow();
    expect(esquemaDaRemocao.parse(base)).toEqual(base);
  });
});

describe("pedirRemocaoDoCatalogo (servidor)", () => {
  it("pedido anônimo: chama a função do banco, motivo aparado, sem contato", async () => {
    expect(await pedir({ data: { ...base, motivo: "  não autorizei  " } })).toEqual({
      ok: true,
      efeito: "removido",
    });
    expect(estado.chamadas).toEqual([
      {
        nome: "brizu_pedir_remocao_do_catalogo",
        args: {
          _slug: "barbearia-do-ze-centro",
          _motivo: "não autorizei",
          _contato: null,
          _consentimento: false,
        },
      },
    ]);
    // o limite conta por uma chave cifrada, com prefixo próprio
    expect(estado.chaves).toHaveLength(1);
    expect(estado.chaves[0]).toMatch(/^remocao-catalogo:[0-9a-f]{32}$/);
    expect(JSON.stringify([estado.chaves, estado.chamadas])).not.toContain("1.2.3.4");
  });

  it("motivo em branco vira nulo", async () => {
    await pedir({ data: { ...base, motivo: "   " } });
    expect(estado.chamadas[0]?.args._motivo).toBeNull();
  });

  it("chave do limite: muda com o dia e com o segredo, nunca traz o IP", async () => {
    const dia1 = new Date("2026-12-09T10:00:00Z");
    const a = await chaveDoLimite("1.2.3.4", dia1, "segredo-a");
    expect(a).not.toBe(
      await chaveDoLimite("1.2.3.4", new Date("2026-12-10T10:00:00Z"), "segredo-a"),
    );
    expect(a).not.toBe(await chaveDoLimite("1.2.3.4", dia1, "segredo-b"));
    expect(a).not.toContain("1.2.3.4");
  });

  it("sem segredo no servidor: não conta nem grava", async () => {
    const antes = { otp: process.env.OTP_HMAC_SECRET, cron: process.env.CRON_SECRET };
    delete process.env.OTP_HMAC_SECRET;
    delete process.env.CRON_SECRET;
    try {
      expect(await pedir({ data: base })).toEqual({ ok: false, motivo: "falha" });
      expect(estado.chaves).toEqual([]);
      expect(estado.chamadas).toEqual([]);
    } finally {
      if (antes.otp !== undefined) process.env.OTP_HMAC_SECRET = antes.otp;
      if (antes.cron !== undefined) process.env.CRON_SECRET = antes.cron;
    }
  });

  it("o limite vem antes de tudo", async () => {
    estado.permitido = false;
    expect(await pedir({ data: { ...base, contato: "xx", consentimento: true } })).toEqual({
      ok: false,
      motivo: "limite",
    });
    expect(estado.chamadas).toEqual([]);
  });

  it("contato: inválido recusa, sem consentimento recusa, com consentimento vai normalizado", async () => {
    expect(await pedir({ data: { ...base, contato: "xx", consentimento: true } })).toEqual({
      ok: false,
      motivo: "contato_invalido",
    });
    expect(await pedir({ data: { ...base, contato: "dono@exemplo.com" } })).toEqual({
      ok: false,
      motivo: "sem_consentimento",
    });
    expect(estado.chamadas).toEqual([]);
    expect(
      await pedir({ data: { ...base, contato: "(11) 98765-4321", consentimento: true } }),
    ).toEqual({ ok: true, efeito: "removido" });
    expect(estado.chamadas[0]?.args).toMatchObject({
      _contato: "+5511987654321",
      _consentimento: true,
    });
  });

  it("consentimento sem contato não vai ao banco como verdadeiro", async () => {
    await pedir({ data: { ...base, consentimento: true } });
    expect(estado.chamadas[0]?.args._consentimento).toBe(false);
  });

  it("perfil já reivindicado: o banco só registra e a resposta diz isso", async () => {
    estado.resposta = { id: "id", efeito: "registrado" };
    expect(await pedir({ data: base })).toEqual({ ok: true, efeito: "registrado" });
  });

  it("recusas do banco: perfil fora da vitrine, teto, retenção e falha", async () => {
    estado.erro = { code: "P0001", message: "perfil_nao_encontrado" };
    expect(await pedir({ data: base })).toEqual({ ok: false, motivo: "nao_encontrado" });
    estado.erro = { code: "P0001", message: "limite_global" };
    expect(await pedir({ data: base })).toEqual({ ok: false, motivo: "limite" });
    estado.erro = { code: "P0001", message: "retencao_falhou" };
    expect(await pedir({ data: base })).toEqual({ ok: false, motivo: "falha" });
    estado.erro = { code: "XX000", message: "qualquer" };
    expect(await pedir({ data: base })).toEqual({ ok: false, motivo: "falha" });
  });
});

describe("lista da plataforma", () => {
  it("só super admin; não traz contato nem motivo, só se havia contato", async () => {
    estado.linhas = [
      {
        id: "p1",
        slug: "barbearia-do-ze-centro",
        cidade: "Registro",
        uf: "SP",
        status: "removido_da_vitrine",
        created_at: "2026-12-09T10:00:00Z",
        resolvido_em: null,
        contato_consentido_em: "2026-12-09T10:00:00Z",
      },
    ];
    const lista = await listar();
    expect(estado.selecionado).not.toContain("motivo");
    // minimização: o valor do contato nem é lido
    expect(estado.selecionado.split(/,\s*/)).not.toContain("contato");
    expect(lista).toEqual([
      {
        id: "p1",
        slug: "barbearia-do-ze-centro",
        cidade: "Registro",
        uf: "SP",
        status: "removido_da_vitrine",
        created_at: "2026-12-09T10:00:00Z",
        resolvido_em: null,
        tem_contato: true,
      },
    ]);
    expect(lista[0]).not.toHaveProperty("contato_consentido_em");
  });

  it("abertos e resolvidos em filtros separados, mais recentes primeiro", async () => {
    await listarPagina({ data: { filtro: "abertos", depoisDe: null } });
    expect(estado.filtros).toEqual([["is", "resolvido_em", null]]);
    estado.filtros = [];
    await listarPagina({ data: { filtro: "resolvidos", depoisDe: null } });
    expect(estado.filtros).toEqual([["not", "resolvido_em", "is", null]]);
    expect(estado.ordens.slice(0, 2)).toEqual([
      { coluna: "created_at", opcoes: { ascending: false } },
      { coluna: "id", opcoes: { ascending: false } },
    ]);
  });

  const pedidoN = (n: number) => ({
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    slug: `loja-${n}`,
    cidade: null,
    uf: null,
    status: "mantido_fora",
    created_at: `2026-12-09T10:00:00.${String(n).padStart(6, "0")}+00:00`,
    resolvido_em: "2026-12-10T10:00:00+00:00",
    contato_consentido_em: null,
  });

  it("página cheia: 50 pedidos e o cursor do último; lê um a mais para saber", async () => {
    estado.linhas = Array.from({ length: 51 }, (_, i) => pedidoN(i + 1));
    const r = await listarPagina({ data: { filtro: "resolvidos", depoisDe: null } });
    expect(estado.limite).toBe(51);
    expect(r.pedidos).toHaveLength(50);
    expect(r.proxima).toEqual({ criadoEm: pedidoN(50).created_at, id: pedidoN(50).id });
  });

  it("última página: sem cursor", async () => {
    estado.linhas = [pedidoN(1)];
    const r = await listarPagina({ data: { filtro: "resolvidos", depoisDe: null } });
    expect(r.proxima).toBeNull();
  });

  it("página seguinte: compara (created_at, id) com o valor entre aspas", async () => {
    const cursor = { criadoEm: pedidoN(50).created_at, id: pedidoN(50).id };
    await listarPagina({ data: { filtro: "resolvidos", depoisDe: cursor } });
    const c = `"${cursor.criadoEm}"`;
    const i = `"${cursor.id}"`;
    expect(estado.filtros).toContainEqual([
      "or",
      `created_at.lt.${c},and(created_at.eq.${c},id.lt.${i})`,
    ]);
  });

  it("cursor ou filtro fora do formato é recusado antes de consultar", async () => {
    const ruim = [
      { filtro: "todos", depoisDe: null },
      { filtro: "abertos", depoisDe: { criadoEm: "ontem", id: pedidoN(1).id } },
      { filtro: "abertos", depoisDe: { criadoEm: pedidoN(1).created_at, id: "1),id.gt.(0" } },
      { filtro: "abertos", depoisDe: null, extra: 1 },
    ];
    for (const data of ruim) await expect(listarPagina({ data })).rejects.toThrow();
    expect(estado.filtros).toEqual([]);
  });

  it("quem não é super admin não lê", async () => {
    estado.superAdmin = false;
    await expect(listar()).rejects.toThrow("Acesso restrito");
  });
});

describe("resolução do pedido (plataforma)", () => {
  const pedido = "11111111-1111-4111-8111-111111111111";

  it("passa quem decidiu (o usuário da sessão), a decisão e o motivo", async () => {
    estado.erro = null;
    await resolver({ data: { id: pedido, decisao: "restaurar", motivo: "não era o titular" } });
    expect(estado.chamadas).toEqual([
      {
        nome: "brizu_resolver_pedido_de_remocao",
        args: { _pedido: pedido, _decisao: "restaurar", _motivo: "não era o titular", _ator: "u1" },
      },
    ]);
    // a auditoria é gravada pela função do banco, na mesma transação (prova SQL)
  });

  it("quem não é super admin não resolve; entrada estranha é recusada", async () => {
    estado.superAdmin = false;
    await expect(
      resolver({ data: { id: pedido, decisao: "manter", motivo: null } }),
    ).rejects.toThrow("Acesso restrito");
    estado.superAdmin = true;
    await expect(
      resolver({ data: { id: pedido, decisao: "apagar", motivo: null } }),
    ).rejects.toThrow();
    await expect(
      resolver({ data: { id: pedido, decisao: "manter", motivo: null, ator: "x" } }),
    ).rejects.toThrow();
    expect(estado.chamadas).toEqual([]);
  });

  it("recusas do banco viram mensagens claras", async () => {
    estado.erro = { code: "P0001", message: "motivo_obrigatorio" };
    await expect(
      resolver({ data: { id: pedido, decisao: "restaurar", motivo: null } }),
    ).rejects.toThrow("escreva o motivo");
    estado.erro = { code: "P0001", message: "pedido_ja_resolvido" };
    await expect(
      resolver({ data: { id: pedido, decisao: "manter", motivo: null } }),
    ).rejects.toThrow("já foi resolvido");
  });
});

describe("retenção: a tela promete o que o banco faz", () => {
  it("6 meses para o contato do pedido, na migração e na tela", () => {
    const migracao = readFileSync(
      resolve(
        __dirname,
        "../..",
        "supabase/migrations/20261124002200_brizu_catalogo_nao_reivindicado.sql",
      ),
      "utf8",
    );
    expect(RETENCAO_CONTATO_REMOCAO_MESES).toBe(6);
    expect(migracao).toContain(
      `contato_consentido_em < now() - interval '${RETENCAO_CONTATO_REMOCAO_MESES} months'`,
    );
    expect(migracao).toContain("CHECK ((contato IS NULL) = (contato_consentido_em IS NULL))");
  });
});
