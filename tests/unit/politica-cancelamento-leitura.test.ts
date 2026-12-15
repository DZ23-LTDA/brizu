/**
 * Defeito visto pela dona: loja em modo de leitura (teste encerrado) abria
 * /admin/protecao com o toast em inglês "new row violates row-level security
 * policy "dz23_write_gate" …" e o cartão "Não foi possível carregar". A LEITURA
 * da política fazia INSERT da política padrão quando a loja não tinha linha.
 *
 * O banco falso abaixo faz o que o banco faz numa loja sem escrita: o SELECT
 * passa (vazio) e qualquer INSERT/UPSERT em `barber_cancellation_policies` é
 * recusado com 42501 pela trava `dz23_write_gate`. Sem a correção, o primeiro
 * teste falha com esse erro.
 */
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

const banco = vi.hoisted(() => ({
  linha: null as null | Record<string, unknown>,
  erroDoSelect: null as null | { code: string; message: string },
  podeEscrever: false as boolean | "erro",
  gravacoes: [] as Array<{ tabela: string; op: string }>,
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
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const LOJA_DO_TESTE = "3a674076-695b-4c1c-8350-96920ad25824";

const RECUSA_DA_TRAVA = {
  code: "42501",
  message:
    'new row violates row-level security policy "dz23_write_gate" for table "barber_cancellation_policies"',
};

function supabaseFalso() {
  const gravar = (tabela: string, op: string) => {
    banco.gravacoes.push({ tabela, op });
    const r = { data: null, error: RECUSA_DA_TRAVA };
    const fim = {
      select: () => fim,
      single: async () => r,
      maybeSingle: async () => r,
      then: (ok: (v: typeof r) => unknown) => Promise.resolve(r).then(ok),
    };
    return fim;
  };
  return {
    from: (tabela: string) => ({
      select: () => {
        const filtro = {
          eq: () => filtro,
          maybeSingle: async () =>
            banco.erroDoSelect
              ? { data: null, error: banco.erroDoSelect }
              : { data: banco.linha, error: null },
        };
        return filtro;
      },
      insert: () => gravar(tabela, "insert"),
      upsert: () => gravar(tabela, "upsert"),
      update: () => gravar(tabela, "update"),
    }),
    rpc: async (nome: string, args: Record<string, unknown>) => {
      if (nome !== "dz23_can_write") throw new Error(`rpc inesperada: ${nome}`);
      // a assinatura real é dz23_can_write(_shop_id uuid)
      if (JSON.stringify(args) !== JSON.stringify({ _shop_id: LOJA_DO_TESTE }))
        throw new Error(`argumentos inesperados: ${JSON.stringify(args)}`);
      return banco.podeEscrever === "erro"
        ? { data: null, error: { code: "57014", message: "canceling statement due to timeout" } }
        : { data: banco.podeEscrever, error: null };
    },
  };
}

const { getCancellationPolicy, updateCancellationPolicy, valorDaFalta, POLITICA_INICIAL } =
  await import("@/lib/revenue-protection.functions");
const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";
const ler = () =>
  (
    getCancellationPolicy as unknown as (a: {
      data: { shopId: string };
      context: unknown;
    }) => Promise<{
      politica: Record<string, unknown>;
      salva: boolean;
      podeAlterar: boolean;
      semAlterar: string | null;
    }>
  )({ data: { shopId: LOJA }, context: { supabase: supabaseFalso() } });

beforeEach(() => {
  banco.linha = null;
  banco.erroDoSelect = null;
  banco.podeEscrever = false;
  banco.gravacoes = [];
});

describe("getCancellationPolicy é só leitura", () => {
  it("loja em modo de leitura sem política abre sem erro, com os valores iniciais e sem gravar", async () => {
    const r = await ler();
    expect(r).toEqual({
      politica: { shop_id: LOJA, ...POLITICA_INICIAL },
      salva: false,
      podeAlterar: false,
      semAlterar: "modo_leitura",
    });
    expect(banco.gravacoes).toEqual([]);
  });

  it("os valores iniciais são os DEFAULT da tabela (lidos da migração)", () => {
    const ddl = readFileSync(
      resolve(process.cwd(), "supabase/migrations/20261124000000_brizu_schema_inicial.sql"),
      "utf8",
    );
    const tabela = ddl.slice(
      ddl.indexOf("CREATE TABLE public.barber_cancellation_policies ("),
      ddl.indexOf(");", ddl.indexOf("CREATE TABLE public.barber_cancellation_policies (")),
    );
    const padrao = (coluna: string) =>
      tabela.match(new RegExp(`\\b${coluna} \\w+ DEFAULT (\\w+) NOT NULL`))?.[1];
    expect({
      free_window_hours: Number(padrao("free_window_hours")),
      partial_window_hours: Number(padrao("partial_window_hours")),
      partial_percent: Number(padrao("partial_percent")),
      no_show_percent: Number(padrao("no_show_percent")),
      enabled: padrao("enabled") === "true",
    }).toEqual(POLITICA_INICIAL);
    // nenhuma migração posterior muda esses DEFAULT
    const posteriores = readdirSync(resolve(process.cwd(), "supabase/migrations"))
      .filter((f) => f > "20261124000000_brizu_schema_inicial.sql")
      .map((f) => readFileSync(resolve(process.cwd(), "supabase/migrations", f), "utf8"))
      .filter((sql) => /ALTER TABLE[^;]*barber_cancellation_policies[^;]*SET DEFAULT/i.test(sql));
    expect(posteriores).toEqual([]);
  });

  it("loja com política salva devolve a linha do banco", async () => {
    banco.podeEscrever = true;
    banco.linha = {
      shop_id: LOJA,
      free_window_hours: 12,
      partial_window_hours: 3,
      partial_percent: 40,
      no_show_percent: 80,
      enabled: false,
    };
    const r = await ler();
    expect(r).toEqual({ politica: banco.linha, salva: true, podeAlterar: true, semAlterar: null });
    expect(banco.gravacoes).toEqual([]);
  });

  it("erro do SELECT vira erro em português, sem tentar gravar", async () => {
    banco.erroDoSelect = { code: "PGRST000", message: "Could not connect to the database" };
    await expect(ler()).rejects.toThrow(
      "Não foi possível ler a política de cancelamento desta loja.",
    );
    expect(banco.gravacoes).toEqual([]);
  });

  it("sem resposta da trava, deixa tentar salvar (a RLS decide) e avisa que não confirmou", async () => {
    banco.podeEscrever = "erro";
    const r = await ler();
    expect(r.podeAlterar).toBe(true);
    expect(r.semAlterar).toBe("nao_confirmada");
    expect(r.salva).toBe(false);
    expect(banco.gravacoes).toEqual([]);
  });

  it("o primeiro salvar cria a linha (upsert por loja), não um update que não acha nada", async () => {
    const r = await (
      updateCancellationPolicy as unknown as (a: {
        data: Record<string, unknown>;
        context: unknown;
      }) => Promise<unknown>
    )({
      data: {
        shopId: LOJA,
        freeWindowHours: 24,
        partialWindowHours: 2,
        partialPercent: 50,
        noShowPercent: 100,
        enabled: true,
      },
      context: { supabase: supabaseFalso() },
    }).catch((e: unknown) => e);
    expect(banco.gravacoes).toEqual([{ tabela: "barber_cancellation_policies", op: "upsert" }]);
    // a loja do banco falso está em modo de leitura: o banco recusa e o erro sobe
    expect(r).toMatchObject({ code: "42501" });
  });

  it("sem política salva, a falta não cobra nada (o texto da tela é verdadeiro)", () => {
    expect(valorDaFalta(80, null)).toEqual({ percent: 0, amount: 0 });
    expect(valorDaFalta(80, undefined)).toEqual({ percent: 0, amount: 0 });
  });
});
