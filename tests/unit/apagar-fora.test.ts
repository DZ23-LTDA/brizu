/**
 * O que foi apagado aqui sai da Stripe e do Google (R64-G, migração 20261124003391), por comportamento: a rotina de verdade
 * contra uma Stripe e um Google simulados, que guardam estado e respondem como as APIs deles.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const FICHA = "11111111-1111-4111-8111-111111111111";
const LOJA = "22222222-2222-4222-8222-222222222222";
const PROF = "33333333-3333-4333-8333-333333333333";

type Objeto = Record<string, unknown> & { id: string; customer?: string; charge?: string };
const m = vi.hoisted(() => ({
  fila: [] as Record<string, unknown>[],
  erroDaFila: null as unknown,
  emUso: { data: false as boolean | null, error: null as unknown },
  baixas: [] as Record<string, unknown>[],
  registros: [] as unknown[],
  ambientes: [] as string[],
  cadastros: new Map<string, Record<string, unknown>>(),
  objetos: {} as Record<string, Record<string, unknown>[]>,
  apagar: null as null | (() => unknown),
  conexao: null as Record<string, unknown> | null,
  acesso: "chave" as string | null,
  evento: { ok: true } as { ok: boolean; reason?: string },
  eventos: [] as unknown[][],
  porMarca: null as { resourceName: string } | null,
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: (nome: string, args: Record<string, unknown>) => {
      if (nome === "brizu_situacao_apagar_fora")
        return { maybeSingle: async () => ({ data: { com_falha: 0 }, error: null }) };
      if (nome === "brizu_reservar_apagar_fora")
        return Promise.resolve({ data: m.erroDaFila ? null : m.fila, error: m.erroDaFila });
      if (nome === "brizu_apagar_fora_em_uso") return Promise.resolve(m.emUso);
      if (nome !== "brizu_concluir_apagar_fora") throw new Error(`rpc inesperada: ${nome}`);
      m.baixas.push(args);
      return Promise.resolve({ data: true, error: null });
    },
  },
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: {
    info: (...a: unknown[]) => m.registros.push(a),
    warn: (...a: unknown[]) => m.registros.push(a),
    error: (...a: unknown[]) => m.registros.push(a),
  },
}));
vi.mock("@/lib/financeiro/stripe.server", () => {
  const lista = (nome: string) => (filtro: { customer?: string; charge?: string }) =>
    (m.objetos[nome] ?? []).filter((o) =>
      filtro.charge ? o.charge === filtro.charge : o.customer === filtro.customer,
    );
  return {
    ambienteStripe: () => "sandbox",
    createStripeClient: (ambiente: string) => {
      m.ambientes.push(ambiente);
      return {
        customers: {
          retrieve: async (id: string) => {
            const c = m.cadastros.get(id);
            if (!c)
              throw Object.assign(new Error(`No such customer: ${id} maria@x.invalid`), {
                code: "resource_missing",
                type: "StripeInvalidRequestError",
              });
            return c;
          },
          del: async (id: string) => {
            if (m.apagar) return m.apagar();
            m.cadastros.set(id, { id, deleted: true });
            return { id, deleted: true };
          },
        },
        subscriptions: { list: lista("assinaturas") },
        paymentIntents: { list: lista("pagamentos") },
        charges: { list: lista("cobrancas") },
        disputes: { list: lista("contestacoes") },
        refunds: { list: lista("estornos") },
      };
    },
  };
});
vi.mock("@/lib/quest/google-calendar-api.server", () => ({
  getCalendarTokenRow: async () => m.conexao,
  getValidAccessToken: async () => m.acesso,
}));
vi.mock("@/lib/google/google-calendar.server", () => ({
  upsertEventForAppointment: async (...a: unknown[]) => {
    m.eventos.push(a);
    return m.evento;
  },
}));
vi.mock("@/lib/clientes/google-contatos.server", () => ({
  procurarPorMarcador: async () => m.porMarca,
}));

const { apagarForaDoBrizu } = await import("@/lib/lgpd/apagar-fora.server");

const linha = (extra: Record<string, unknown> = {}) => ({
  id: "l1",
  reserva: "r1",
  tipo: "stripe_ficha",
  referencia: "cus_1",
  shop_id: LOJA,
  client_id: FICHA,
  professional_id: null,
  conta: null,
  ambiente: null,
  ...extra,
});
const contato = (extra: Record<string, unknown> = {}) =>
  linha({
    tipo: "google_contato",
    referencia: "people/c1",
    professional_id: PROF,
    conta: createHash("sha256").update("dona@x.invalid").digest("hex"),
    ...extra,
  });
const cadastro = (extra: Record<string, unknown> = {}) => ({
  id: "cus_1",
  metadata: { dz23_client_id: FICHA, dz23_shop_id: LOJA },
  ...extra,
});
const apagado = () => m.cadastros.get("cus_1")?.deleted === true;
let chamadas: string[];
let respostaDoGoogle: number;

beforeEach(() => {
  Object.assign(m, {
    fila: [linha()],
    erroDaFila: null,
    emUso: { data: false, error: null },
    baixas: [],
    registros: [],
    ambientes: [],
    cadastros: new Map([["cus_1", cadastro()]]),
    objetos: {},
    apagar: null,
    conexao: { email: "Dona@x.invalid", refresh_token_enc: "enc" },
    acesso: "chave",
    evento: { ok: true },
    eventos: [],
    porMarca: null,
  });
  chamadas = [];
  respostaDoGoogle = 200;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    chamadas.push(`${init?.method} ${url}`);
    return new Response(null, { status: respostaDoGoogle });
  });
});
const rodar = async () => {
  await apagarForaDoBrizu();
  return m.baixas.map((b) => [b._resultado, b._motivo]);
};

describe("Stripe", () => {
  it("apaga o cadastro da ficha e só então dá baixa", async () => {
    expect(await rodar()).toEqual([["feito", undefined]]);
    expect(apagado()).toBe(true);
    expect(m.ambientes).toEqual(["sandbox"]);
  });

  it("já apagado lá: dá baixa sem apagar de novo", async () => {
    m.cadastros.set("cus_1", { id: "cus_1", deleted: true });
    m.apagar = () => {
      throw new Error("não devia apagar");
    };
    expect(await rodar()).toEqual([["feito", undefined]]);
  });

  it("ATAQUE: a Stripe não conhece o cadastro (outra conta ou ambiente) e o Brizu diria apagado", async () => {
    m.cadastros.clear();
    expect(await rodar()).toEqual([["repetir", "resource_missing"]]);
  });

  type Recusa = [caso: string, apagar: () => unknown, motivo: string];
  it.each<Recusa>([
    ["responde sem confirmar", () => ({ id: "cus_1" }), "nao_confirmado"],
    [
      "cai no meio",
      () => {
        throw Object.assign(new Error("x"), { type: "StripeConnectionError" });
      },
      "StripeConnectionError",
    ],
    ...["StripeAuthenticationError", "StripePermissionError"].map(
      (type): Recusa => [
        `recusa a chave (${type})`,
        () => {
          throw Object.assign(new Error("x"), { type, code: "api_key_expired" });
        },
        "stripe_acesso_recusado",
      ],
    ),
  ])("ATAQUE: a Stripe %s: não conta como apagado", async (_caso, apagar, motivo) => {
    m.apagar = apagar;
    expect(await rodar()).toEqual([["repetir", motivo]]);
  });

  it.each([
    ["com código", "api_key_expired", "api_key_expired"],
    ["sem código", undefined, "StripePermissionError"],
  ])("a chave recusada %s: o log leva só o código técnico", async (_caso, code, codigo) => {
    m.apagar = () => {
      throw Object.assign(new Error("Invalid key for cus_1 maria@x.invalid"), {
        type: "StripePermissionError",
        code,
      });
    };
    await rodar();
    expect(m.registros).toContainEqual(["[apagar-fora] Stripe recusou o acesso", { codigo }]);
    expect(JSON.stringify(m.registros)).not.toMatch(/Invalid|cus_|@/);
  });

  it.each([
    ["de outra ficha", { dz23_client_id: "outra", dz23_shop_id: LOJA }],
    ["de outro estabelecimento", { dz23_client_id: FICHA, dz23_shop_id: "outra" }],
    ["sem dono escrito", {}],
  ])("ATAQUE: o cadastro é %s: não apaga", async (_caso, metadata) => {
    m.cadastros.set("cus_1", cadastro({ metadata }));
    expect(await rodar()).toEqual([["repetir", "cadastro_nao_confere"]]);
    expect(apagado()).toBe(false);
  });

  it("ATAQUE: o cadastro serve a outra pessoa, ou não deu para conferir: não apaga", async () => {
    m.emUso = { data: true, error: null };
    expect(await rodar()).toEqual([["esperar", "em_uso"]]);
    m.baixas = [];
    m.emUso = { data: null, error: { code: "x" } };
    expect(await rodar()).toEqual([["repetir", "uso_nao_conferido"]]);
    expect(apagado()).toBe(false);
  });

  const DO_CADASTRO = { id: "x", customer: "cus_1" };
  const COBRANCA: Objeto = { id: "ch_1", customer: "cus_1", disputed: false };
  it.each<[string, Record<string, Objeto[]>, string]>([
    ["assinatura ativa", { assinaturas: [{ ...DO_CADASTRO, status: "active" }] }, "assinatura"],
    [
      "assinatura em atraso",
      { assinaturas: [{ ...DO_CADASTRO, status: "past_due" }] },
      "assinatura",
    ],
    ["cobrança andando", { pagamentos: [{ ...DO_CADASTRO, status: "processing" }] }, "cobranca"],
    [
      "contestação aberta",
      {
        cobrancas: [{ ...COBRANCA, disputed: true }],
        contestacoes: [{ id: "d", charge: "ch_1", status: "needs_response" }],
      },
      "contestacao",
    ],
    [
      "estorno pendente",
      { cobrancas: [COBRANCA], estornos: [{ id: "re", charge: "ch_1", status: "pending" }] },
      "estorno",
    ],
  ])("ATAQUE: apagar com %s: espera", async (_caso, objetos, motivo) => {
    m.objetos = objetos;
    expect(await rodar()).toEqual([["esperar", motivo]]);
    expect(apagado()).toBe(false);
  });

  it("tudo encerrado, e o que é de outro cadastro, não seguram", async () => {
    m.objetos = {
      assinaturas: [
        { ...DO_CADASTRO, status: "canceled" },
        { id: "y", customer: "cus_2", status: "active" },
      ],
      pagamentos: [{ ...DO_CADASTRO, status: "succeeded" }],
      cobrancas: [{ ...COBRANCA, disputed: true }],
      contestacoes: [{ id: "d", charge: "ch_1", status: "lost" }],
      estornos: [{ id: "re", charge: "ch_1", status: "succeeded" }],
    };
    expect(await rodar()).toEqual([["feito", undefined]]);
  });

  it("ATAQUE: cadastro com cobranças demais não prende a rodada nem conta como apagado", async () => {
    m.objetos = { ...m.objetos, cobrancas: [{ id: "ch_1", customer: "cus_1" }] };
    m.fila = [linha()];
    let agora = 0;
    const relogio = vi.spyOn(Date, "now").mockImplementation(() => (agora += 61_000));
    expect(await rodar()).toEqual([["repetir", "cobrancas_demais"]]);
    relogio.mockRestore();
  });

  it.each([
    ["contestacoes", "lost"],
    ["estornos", "succeeded"],
  ])("ATAQUE: o prazo acaba dentro de %s: não apaga o cadastro", async (lista, status) => {
    let agora = 0;
    const relogio = vi.spyOn(Date, "now").mockImplementation(() => agora);
    const lenta = {
      status,
      get charge() {
        agora = 61_000;
        return "ch_1";
      },
    };
    m.objetos = {
      ...m.objetos,
      cobrancas: [{ id: "ch_1", customer: "cus_1", disputed: true }],
      [lista]: [lenta],
    };
    expect(await rodar()).toEqual([["repetir", "cobrancas_demais"]]);
    expect(apagado()).toBe(false);
    relogio.mockRestore();
  });

  it("ATAQUE: a lista demora além do prazo e volta vazia: não apaga o cadastro", async () => {
    let agora = 0;
    const relogio = vi.spyOn(Date, "now").mockImplementation(() => agora);
    const deOutro = {
      get customer() {
        agora = 61_000;
        return "cus_outro";
      },
    };
    m.objetos = { ...m.objetos, cobrancas: [deOutro] };
    expect(await rodar()).toEqual([["repetir", "cobrancas_demais"]]);
    expect(apagado()).toBe(false);
    relogio.mockRestore();
  });

  it("conta excluída: usa o ambiente em que a assinatura nasceu, e não apaga cadastro que é de uma ficha", async () => {
    m.fila = [linha({ tipo: "stripe_conta", client_id: null, ambiente: "live" })];
    expect(await rodar()).toEqual([["repetir", "cadastro_nao_confere"]]);
    m.baixas = [];
    m.cadastros.set("cus_1", cadastro({ metadata: {} }));
    expect(await rodar()).toEqual([["feito", undefined]]);
    expect(m.ambientes).toEqual(["live", "live"]);
  });
});

describe("Google", () => {
  it("apaga o contato na conta em que ele está", async () => {
    m.fila = [contato()];
    expect(await rodar()).toEqual([["feito", undefined]]);
    expect(chamadas).toEqual(["DELETE https://people.googleapis.com/v1/people/c1:deleteContact"]);
  });

  it("contato que já não existe conta como apagado; recusa do Google, não", async () => {
    m.fila = [contato()];
    respostaDoGoogle = 404;
    expect(await rodar()).toEqual([["feito", undefined]]);
    m.baixas = [];
    respostaDoGoogle = 403;
    expect(await rodar()).toEqual([["repetir", "contato_403"]]);
  });

  it.each([
    ["foi desligada", () => (m.conexao = null), "conexao_retirada"],
    ["é outra conta", () => (m.conexao = { email: "nova@x.invalid" }), "conexao_retirada"],
    ["venceu", () => (m.acesso = null), "conexao_vencida"],
  ])("ATAQUE: a conexão %s: não chama o Google nem diz que apagou", async (_caso, muda, motivo) => {
    m.fila = [contato()];
    muda();
    expect(await rodar()).toEqual([["sem_acesso", motivo]]);
    expect(chamadas).toEqual([]);
  });

  it("contato que estava nascendo é achado pela marca; id fora do formato não vai na URL", async () => {
    m.fila = [contato({ referencia: null })];
    m.porMarca = { resourceName: "people/novo" };
    expect(await rodar()).toEqual([["feito", undefined]]);
    expect(chamadas[0]).toContain("people/novo:deleteContact");
    m.baixas = [];
    m.fila = [contato({ referencia: "people/x/../../y" })];
    expect(await rodar()).toEqual([["repetir", "contato_id_invalido"]]);
    expect(chamadas).toHaveLength(1);
  });

  it("evento: regrava pela ficha já anonimizada, dentro do estabelecimento", async () => {
    m.fila = [contato({ tipo: "google_evento", referencia: "ag1" })];
    expect(await rodar()).toEqual([["feito", undefined]]);
    expect(m.eventos).toEqual([["ag1", LOJA]]);
    for (const [reason, resultado] of [
      ["no_token", "sem_acesso"],
      ["gcal_403", "repetir"],
      ["appointment_not_found", "repetir"],
    ]) {
      m.baixas = [];
      m.evento = { ok: false, reason };
      expect((await rodar())[0]![0]).toBe(resultado);
    }
  });
});

it("ATAQUE: evento de uma conta que não é a conectada agora: não dá por limpo o que ficou na outra", async () => {
  m.fila = [contato({ tipo: "google_evento", referencia: "ag1" })];
  m.conexao = { email: "nova@x.invalid" };
  expect(await rodar()).toEqual([["sem_acesso", "conexao_retirada"]]);
  expect(m.eventos).toEqual([]);
});

it("uma falha não segura as outras, e fila que não se lê é erro", async () => {
  m.fila = [linha({ id: "a", referencia: "cus_sumido" }), linha({ id: "b" })];
  expect(await rodar()).toEqual([
    ["repetir", "resource_missing"],
    ["feito", undefined],
  ]);
  m.erroDaFila = { code: "x" };
  await expect(apagarForaDoBrizu()).rejects.toThrow("apagar_fora_fila_nao_lida");
});

it("o registro não leva id de cadastro, contato, conta nem mensagem de fora", async () => {
  m.fila = [linha({ referencia: "cus_sumido" }), contato()];
  respostaDoGoogle = 500;
  await rodar();
  expect(m.registros).toHaveLength(2);
  expect(JSON.stringify(m.registros)).not.toMatch(/cus_|people|@/);
});

it("a rotina agendada é a mesma na migração, na trava do deploy e no roteiro", () => {
  const mig = readFileSync(
    "supabase/migrations/20261124003391_brizu_apagar_na_stripe_e_no_google.sql",
    "utf8",
  );
  const i = mig.indexOf("'brizu-apagar-fora',\n    '*/10 * * * *',\n    $job$");
  expect(i).toBeGreaterThan(0);
  const a = mig.indexOf("$job$", i) + 5;
  const comando = mig.slice(a, mig.indexOf("$job$", a));
  expect(comando).toContain("/api/public/hooks/apagar-fora");
  const md5 = createHash("md5").update(comando).digest("hex");
  for (const arquivo of [
    "supabase/verificacoes/deploy-rotinas-agendadas.sql",
    "scripts/deploy/pre-checagens.sql",
  ])
    expect(readFileSync(arquivo, "utf8")).toContain(
      `('brizu-apagar-fora', '*/10 * * * *', '${md5}')`,
    );
  expect(readFileSync("docs/deploy/roteiro-de-deploy.md", "utf8")).toContain(
    "select public.brizu_agendar_apagar_fora();",
  );
});

// A regra dos motivos é uma lista. Escrita inteira por duas migrações, a de número maior apaga o motivo da outra sem
// conflito nenhum. Quem acrescenta parte da lista que está no banco, como a 20261124003599.
it("nenhuma migração depois da fila escreve a lista de motivos inteira", () => {
  const pasta = "supabase/migrations";
  const fixas = readdirSync(pasta)
    .filter((n) => n.endsWith(".sql") && n > "20261124003392")
    .filter((n) =>
      /ADD CONSTRAINT brizu_fora_a_apagar_motivo_check\s+CHECK\s*\(+\s*motivo\s+(IN\s*\(\s*'|=\s*ANY)/i.test(
        readFileSync(`${pasta}/${n}`, "utf8"),
      ),
    );
  expect(fixas).toEqual([]);
});
