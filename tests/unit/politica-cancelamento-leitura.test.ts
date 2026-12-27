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
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: {},
  requireSupabaseAuthOuSuporte: {},
}));
vi.mock("@/lib/infra/logger", () => ({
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
  await import("@/lib/financeiro/revenue-protection.functions");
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

  it("os valores iniciais são os DEFAULT da tabela (lidos das migrações)", () => {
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
    // Guarda de código x banco (a prova do DEFAULT no banco é o teste SQL
    // tests/sql/politica-desligada-e-recepcao-le-lembretes.sql). Busca larga de
    // propósito, para só errar acusando: toda migração posterior que cite a tabela e
    // tenha a palavra DEFAULT em qualquer forma (SET, DROP, coluna recriada, comentário
    // entre palavras) tem de estar nesta lista de revisadas. Uma nova quebra o teste até
    // alguém revisar POLITICA_INICIAL e acrescentá-la aqui; nunca passa calada.
    const DIR = resolve(process.cwd(), "supabase/migrations");
    const A_2710 = "20261124002710_brizu_politica_desligada_e_recepcao_le_lembretes.sql";
    const REVISADAS = [
      // DEFAULT de parâmetros de função ou de outras tabelas; a tabela não muda
      "20261124001880_brizu_desfazer_falta.sql",
      "20261124001920_brizu_status_e_checkin_por_rpc.sql",
      "20261124002300_brizu_trava_unica_do_profissional.sql",
      "20261124002310_brizu_ordem_das_travas_da_agenda.sql",
      "20261124002330_brizu_agendado_por.sql",
      "20261124002550_brizu_link_remarcar.sql",
      "20261124003373_brizu_comissao_e_cancelamento_do_proprio.sql",
      // F20: recria funções vigentes (a prontidão e o onboarding citam a política); DEFAULT só de parâmetros de função
      "20261124003035_brizu_duracao_zero_no_motor.sql",
      // recria as funções da agenda para o plano vencido encerrar o que existe; a tabela não muda
      "20261124003389_brizu_plano_vencido_encerra_o_que_existe.sql",
      // recria brizu_gravar_evento_de_falta, que lê a política: DEFAULT de parâmetro e de sinal_retido_cents
      "20261124003156_brizu_devolucao_e_valor_retido.sql",
      // só fecha a tabela à sessão do suporte; DEFAULT de parâmetro e da tabela dos acessos
      "20261124003453_brizu_sessao_de_suporte.sql",
      // enabled passa a nascer desligado
      A_2710,
    ];
    const comDefault = readdirSync(DIR)
      .filter((f) => f > "20261124000000_brizu_schema_inicial.sql")
      .filter((f) => {
        const sql = readFileSync(resolve(DIR, f), "utf8");
        return /barber_cancellation_policies/i.test(sql) && /DEFAULT/i.test(sql);
      })
      .sort();
    expect(comDefault).toEqual([...REVISADAS].sort());
    // a 2710 só troca o DEFAULT de enabled, para false (um único SET DEFAULT no arquivo)
    const sql2710 = readFileSync(resolve(DIR, A_2710), "utf8");
    expect(sql2710.match(/SET\s+DEFAULT/gi)).toHaveLength(1);
    expect(sql2710).toContain(
      "ALTER TABLE public.barber_cancellation_policies ALTER COLUMN enabled SET DEFAULT false;",
    );
    expect({
      free_window_hours: Number(padrao("free_window_hours")),
      partial_window_hours: Number(padrao("partial_window_hours")),
      partial_percent: Number(padrao("partial_percent")),
      no_show_percent: Number(padrao("no_show_percent")),
      enabled: false,
    }).toEqual(POLITICA_INICIAL);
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
      "Não foi possível ler a política de cancelamento deste estabelecimento.",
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
