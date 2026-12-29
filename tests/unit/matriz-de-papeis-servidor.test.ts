import { readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Matriz de papéis, camada 'servidor' (tests/fixtures/matriz-de-papeis.json): cada ação é
 * provada chamando a função do servidor DIRETO, sem a tela, com o banco falso de cada
 * papel. O banco falso responde às funções de papel (brizu_operador_da_agenda,
 * brizu_profissional_do_atendimento, is_shop_manager, is_shop_staff, brizu_dona_da_loja) pela mesma régua
 * delas no banco; o que se prova aqui é que o servidor pergunta a régua certa e para ANTES
 * de qualquer efeito com a chave de serviço (concluir, enviar WhatsApp, gerar áudio).
 */

const LOJA = "11111111-1111-4111-8111-111111111111";
const AP_PROPRIO = "22222222-2222-4222-8222-222222222222";
const AP_COLEGA = "33333333-3333-4333-8333-333333333333";
const USUARIO: Record<string, string | null> = {
  dona: "aaaaaaaa-0000-4000-8000-000000000001",
  dona_socia: "aaaaaaaa-0000-4000-8000-000000000008",
  admin: "aaaaaaaa-0000-4000-8000-000000000002",
  gerente: "aaaaaaaa-0000-4000-8000-000000000003",
  recepcao: "aaaaaaaa-0000-4000-8000-000000000004",
  profissional: "aaaaaaaa-0000-4000-8000-000000000005",
  profissional_outra_loja: "aaaaaaaa-0000-4000-8000-000000000006",
  // sem vínculo nenhum com a loja: saiu da equipe quando a loja trocou de dona
  ex_dona: "aaaaaaaa-0000-4000-8000-000000000009",
  // a conta sem papel na loja é o cliente do agendamento: lê o atendimento, nunca o conclui
  sem_papel: "aaaaaaaa-0000-4000-8000-000000000007",
  anonimo: null,
};
const papelDe = (uid: unknown) =>
  Object.entries(USUARIO).find(([, id]) => id !== null && id === uid)?.[0] ?? null;
const DONA = new Set(["dona", "dona_socia"]);
const OPERADOR = new Set(["dona", "dona_socia", "admin", "gerente", "recepcao"]);
const GERENCIA = new Set(["dona", "dona_socia", "admin", "gerente"]);
const EQUIPE = new Set(["dona", "dona_socia", "admin", "gerente", "recepcao"]);
const CONVERSA = "44444444-4444-4444-8444-444444444444";
const MENSAGEM = "55555555-5555-4555-8555-555555555555";

const estado = vi.hoisted(() => ({
  efeitos: [] as string[],
  podeEscrever: true,
  comandaAberta: { data: [], error: null } as { data: unknown; error: unknown },
  surveySentAt: null as string | null,
  statusDoAtendimento: "completed",
  // quando o atendimento começa, e o que o banco responde ao recusar a conclusão
  inicio: "2026-01-01T12:00:00Z",
  recusaDoBanco: null as string | null,
  mensagensGravadas: [] as unknown[],
  limitePermite: true,
  respostaDoEnvio: { sent: true } as { sent: boolean; skipped?: string },
  envioLanca: false,
  devolucaoFalha: false,
  pagamentos: [] as Array<Record<string, unknown>>,
  estornos: [] as Array<{ payment_id: string; status: string; amount_cents: number }>,
  erroDosPagamentos: null as null | { message: string },
  logErro: vi.fn(),
  jaCancelado: false,
  /** a chave do cancelamento já tinha uma reserva (criado = false) */
  reservaAntiga: false,
  repasseARefazer: false,
  // a reserva do estorno por chave, como brizu_reservar_estorno: a mesma chave não devolve de novo
  devolvidos: new Map<string, number>(),
  estornoLanca: null as null | Error,
  segurarEstorno: null as null | Promise<void>,
  // roda um outro pedido inteiro entre a leitura e a marca do primeiro (a corrida)
  entreLeituraEMarca: null as null | (() => Promise<unknown>),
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
  logger: { info: vi.fn(), warn: vi.fn(), error: estado.logErro, debug: vi.fn() },
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async () => ({
    allowed: estado.limitePermite,
    count: 0,
    retryAfter: estado.limitePermite ? 0 : 60,
  }),
}));
vi.mock("@/lib/atendimento/evolution.server", () => ({
  sendTextForShop: async () => {
    if (estado.envioLanca) throw new Error("instância indisponível");
    estado.efeitos.push("enviou_whatsapp");
    return estado.respostaDoEnvio;
  },
}));
vi.mock("@/lib/financeiro/payments.server", () => ({
  requestRefund: async (_id: string, centavos: number, pedido: { chave: string }) => {
    await estado.segurarEstorno;
    if (estado.estornoLanca) throw estado.estornoLanca;
    if (!estado.devolvidos.has(pedido.chave)) estado.efeitos.push("devolveu");
    estado.devolvidos.set(pedido.chave, centavos);
    return { status: "REFUNDED" };
  },
}));
vi.mock("@/lib/atendimento/tts.server", () => ({
  generateSpeechBase64: async () => {
    estado.efeitos.push("gerou_audio");
    return { base64: "AAAA", mimetype: "audio/mpeg" };
  },
}));
// o número do teste de voz não é de cliente (a recusa é provada em limites-r64f.test.ts)
vi.mock("@/lib/atendimento/ficha-pelo-whatsapp.server", () => ({
  fichaPeloWhatsApp: async () => ({ ficha: null, ambiguo: false, erro: null }),
}));
vi.mock("@/lib/sofia/sofia-barber.server", () => ({
  sofiaBarberReply: async () => {
    estado.efeitos.push("sofia_respondeu");
    return { ok: true };
  },
}));

vi.mock("@/lib/sofia/ai/ai-router.server", () => ({
  aiChat: async () => {
    estado.efeitos.push("gastou_ia");
    return { ok: false, error: "parada_no_teste" };
  },
}));

// a chave de serviço: as funções de papel do banco e as gravações
function construtor(tabela: string) {
  const q: Record<string, unknown> = {};
  let gravando: string | null = null;
  let novaMarca: unknown = undefined;
  let id: unknown = null;
  // a condição da marca no UPDATE: só grava se survey_sent_at ainda é a que foi lida
  let marcaEsperada: { valor: unknown } | null = null;
  for (const m of ["order", "limit", "not"]) q[m] = () => q;
  let pagamento: unknown = null;
  let situacoes: unknown[] = [];
  q.in = (col: string, vals: unknown[]) => {
    if (col === "status") situacoes = vals;
    return q;
  };
  q.eq = (col: string, val: unknown) => {
    if (col === "id") id = val;
    if (col === "payment_id") pagamento = val;
    if (col === "survey_sent_at") marcaEsperada = { valor: val };
    return q;
  };
  q.is = (col: string, val: unknown) => {
    if (col === "survey_sent_at") marcaEsperada = { valor: val };
    return q;
  };
  q.select = () => q;
  q.update = (payload: Record<string, unknown>) => {
    gravando = `update:${tabela}:${Object.keys(payload).join(",")}`;
    if ("survey_sent_at" in payload) novaMarca = payload.survey_sent_at;
    return q;
  };
  q.upsert = () => {
    estado.efeitos.push(`upsert:${tabela}`);
    return q;
  };
  q.insert = (linha: unknown) => {
    estado.efeitos.push(`insert:${tabela}`);
    if (tabela === "whatsapp_messages") estado.mensagensGravadas.push(linha);
    return Object.assign(Promise.resolve({ error: null }), { select: () => q });
  };
  q.single = async () => {
    if (tabela === "whatsapp_conversations")
      return { data: { id: "conv-teste", shop_id: LOJA }, error: null };
    return {
      data: {
        id,
        shop_id: LOJA,
        starts_at: "2031-01-01T10:00:00Z",
        status: estado.statusDoAtendimento,
        survey_sent_at: estado.surveySentAt,
        client_id: "cli-1",
        clients: { name: "Cliente Teste", phone: "11999990000" },
        shops: { name: "Loja Teste" },
      },
      error: null,
    };
  };
  // gravação aguardada direto (sem .select()) ou com .select("id")
  q.then = (ok: (r: unknown) => unknown) =>
    (async () => {
      if (tabela === "customer_payment_refunds")
        return {
          data: estado.estornos.filter(
            (e) => e.payment_id === pagamento && situacoes.includes(e.status),
          ),
          error: null,
        };
      if (tabela === "customer_payments")
        return estado.erroDosPagamentos
          ? { data: null, error: estado.erroDosPagamentos }
          : { data: estado.pagamentos, error: null };
      // a vigia do teste de voz só segue se achar na conversa a fala que o teste gravou
      if (!gravando)
        return {
          data: tabela === "whatsapp_messages" ? estado.mensagensGravadas : [],
          error: null,
        };
      if (novaMarca !== undefined && estado.entreLeituraEMarca) {
        const outro = estado.entreLeituraEMarca;
        estado.entreLeituraEMarca = null;
        await outro();
      }
      if (estado.devolucaoFalha && novaMarca === null)
        return { data: null, error: { message: "fora do ar", code: "57P01" } };
      // a troca condicional da marca, como o Postgres faz numa linha só
      if (novaMarca !== undefined && marcaEsperada) {
        if (marcaEsperada.valor !== estado.surveySentAt) return { data: [], error: null };
        estado.surveySentAt = novaMarca as string | null;
      }
      estado.efeitos.push(gravando);
      return { data: [{ id }], error: null };
    })().then(ok);
  return q;
}
const admin = {
  rpc: async (nome: string, args: Record<string, unknown>) => {
    const papel = papelDe(args._user_id);
    switch (nome) {
      case "brizu_operador_da_agenda":
        return { data: args._shop_id === LOJA && !!papel && OPERADOR.has(papel), error: null };
      case "brizu_profissional_do_atendimento":
        return {
          data: papel === "profissional" && args._appointment_id === AP_PROPRIO,
          error: null,
        };
      case "is_shop_manager":
        return { data: args._shop_id === LOJA && !!papel && GERENCIA.has(papel), error: null };
      case "complete_appointment_with_consumption":
        if (estado.recusaDoBanco) return { data: null, error: { message: estado.recusaDoBanco } };
        estado.efeitos.push("concluiu");
        return {
          data: [
            {
              appointment_id: args._appointment_id,
              consumptions_created: 0,
              stock_movements_created: 0,
              idempotent_hit: false,
            },
          ],
          error: null,
        };
      default:
        throw new Error(`rpc inesperada pela chave de serviço: ${nome}`);
    }
  },
  from: construtor,
};
// getter: a fábrica pode rodar antes de `admin` existir (o teto da IA importa o cliente no topo)
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return admin;
  },
}));

// a sessão de quem pede: lê o atendimento pela RLS e pergunta o plano e a dona
function sessao(papel: string) {
  const uid = USUARIO[papel];
  return {
    rpc: async (nome: string, args: Record<string, unknown>) => {
      // a régua de papel de cancel_appointment é provada no banco (tests/sql/matriz-de-papeis.sql)
      if (nome === "cancel_appointment") {
        const ja = estado.jaCancelado;
        if (!ja) estado.efeitos.push("cancelou");
        estado.jaCancelado = true;
        return { data: [{ ok: true, error: ja ? "already_canceled" : null }], error: null };
      }
      // brizu_cancelar_e_devolver com a MESMA regra do banco (a prova é tests/sql/devolucao-e-valor-retido.sql)
      if (nome === "brizu_cancelar_e_devolver") {
        if (args._appointment_id !== AP_PROPRIO || !DONA.has(papel))
          return { data: { ok: false, code: "NAO_ENCONTRADO" }, error: null };
        if (estado.jaCancelado) return { data: { ok: true, code: "JA_CANCELADO" }, error: null };
        if (estado.repasseARefazer)
          return { data: { ok: false, code: "REPASSE_A_REFAZER" }, error: null };
        if (estado.reservaAntiga)
          return { data: { ok: false, code: "DEVOLUCAO_JA_PEDIDA" }, error: null };
        const pago = estado.pagamentos.find((p) => p.id === args._payment_id) as
          | typeof PAGO
          | undefined;
        if (!pago || pago.amount_cents - pago.refunded_cents !== args._saldo_cents)
          return { data: { ok: false, code: "VALOR_MUDOU" }, error: null };
        estado.jaCancelado = true;
        estado.efeitos.push("cancelou");
        return { data: { ok: true }, error: null };
      }
      if (nome === "dz23_can_write" || nome === "brizu_pode_encerrar")
        return { data: estado.podeEscrever, error: null };
      if (nome === "brizu_dona_da_loja")
        return {
          data: args._shop_id === LOJA && args._user_id === uid && DONA.has(papel),
          error: null,
        };
      if (nome === "is_shop_staff")
        return {
          data: args._shop_id === LOJA && args._user_id === uid && EQUIPE.has(papel),
          error: null,
        };
      // o cliente do agendamento é a conta sem papel na loja
      if (nome === "eh_agendamento_do_usuario")
        return { data: args._client_id === "cli-1" && papel === "sem_papel", error: null };
      throw new Error(`rpc inesperada pela sessão: ${nome}`);
    },
    from: (tabela: string) => {
      const filtros: Record<string, unknown> = {};
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = (col: string, val: unknown) => {
        filtros[col] = val;
        return q;
      };
      q.gt = (col: string) => {
        filtros[`${col}>`] = true;
        return q;
      };
      q.order = () => q;
      q.not = () => q;
      // as mensagens da conversa: uma, e nenhuma mais nova que ela
      q.limit = async () => {
        if (tabela === "comandas") {
          if (filtros.appointment_id !== AP_PROPRIO || filtros.status !== "open")
            throw new Error("comanda de outro atendimento ou situação");
          return estado.comandaAberta;
        }
        return {
          data: filtros["created_at>"]
            ? []
            : [{ direction: "inbound", body: "oi", created_at: "2031-01-01T09:00:00Z" }],
          error: null,
        };
      };
      q.maybeSingle = async () => {
        if (tabela === "whatsapp_conversations")
          return {
            data: {
              id: CONVERSA,
              shop_id: LOJA,
              phone: "11999990000",
              client_id: "cli-1",
              unread_count: 1,
              last_message_at: "2031-01-01T09:00:00Z",
            },
            error: null,
          };
        if (tabela === "whatsapp_messages")
          return { data: { id: MENSAGEM, created_at: "2031-01-01T09:00:00Z" }, error: null };
        if (tabela === "clients") return { data: null, error: null };
        if (tabela === "shops") return { data: { timezone: "America/Sao_Paulo" }, error: null };
        if (tabela !== "appointments") throw new Error(`leitura inesperada: ${tabela}`);
        const ap = filtros.id;
        const le =
          OPERADOR.has(papel) ||
          (papel === "profissional" && ap === AP_PROPRIO) ||
          papel === "sem_papel";
        return {
          data: le
            ? {
                id: ap,
                shop_id: LOJA,
                client_id: "cli-1",
                agendado_por: null,
                starts_at: estado.inicio,
                shops: { timezone: "Asia/Tokyo" },
              }
            : null,
          error: null,
        };
      };
      return q;
    },
  };
}
const contexto = (papel: string) => ({ supabase: sessao(papel), userId: USUARIO[papel] });

import { setAppointmentStatusServer } from "@/lib/financeiro/consumption.functions";
import { sendPostServiceSurvey } from "@/lib/barber-notifications.functions";
import {
  pagoDoAtendimento,
  pagoDoMeuAgendamento,
} from "@/lib/financeiro/pago-no-cancelamento.functions";
import { analyzeContactAI } from "@/lib/atendimento/contact-ai.functions";
import { markConversationRead } from "@/lib/atendimento/whatsapp-inbox.functions";
import { previewVoice } from "@/lib/loja/voice-preview.functions";
import { sendSofiaWhatsAppVoiceTest } from "@/lib/sofia/sofia-barber.functions";

type Chamada = (a: { data: unknown; context: unknown }) => Promise<unknown>;
const chamar = (fn: unknown, data: unknown, papel: string) =>
  (fn as Chamada)({ data, context: contexto(papel) });

const PAGO = {
  id: "pag-1",
  status: "PAID",
  amount_cents: 1500,
  refunded_cents: 0,
  method: "PIX",
  created_at: "2031-01-01T09:00:00Z",
};
type RespostaDoPago =
  | { ok: true; pago: { saldoCentavos: number; pagamentoId: string | null } | null }
  | { ok: false };
const verPago = async (appointmentId: string, papel: string) => {
  estado.pagamentos = [PAGO];
  const r = (await chamar(
    pagoDoAtendimento,
    { shopId: LOJA, appointmentId },
    papel,
  )) as RespostaDoPago;
  return r.ok && r.pago?.saldoCentavos === 1500;
};

const PAGAMENTO = "66666666-6666-4666-8666-666666666666";
const cancelarEDevolver = (papel: string, pagamentoId = PAGAMENTO) =>
  chamar(
    setAppointmentStatusServer,
    {
      shopId: LOJA,
      appointmentId: AP_PROPRIO,
      status: "canceled",
      devolver: { pagamentoId, saldoCentavos: 1500 },
    },
    papel,
  ) as Promise<{
    ok: boolean;
    idempotentHit?: boolean;
    devolucao?: string;
    comandaAberta?: boolean;
  }>;

/** true = a ação aconteceu (o efeito com a chave de serviço foi feito) */
const PROVAS_DE_SERVIDOR: Record<string, (papel: string) => Promise<boolean>> = {
  async concluir_atendimento_proprio(papel) {
    const r = (await chamar(
      setAppointmentStatusServer,
      { shopId: LOJA, appointmentId: AP_PROPRIO, status: "completed" },
      papel,
    )) as { ok: boolean };
    return r.ok && estado.efeitos.includes("concluiu");
  },
  async concluir_atendimento_de_colega(papel) {
    const r = (await chamar(
      setAppointmentStatusServer,
      { shopId: LOJA, appointmentId: AP_COLEGA, status: "completed" },
      papel,
    )) as { ok: boolean };
    return r.ok && estado.efeitos.includes("concluiu");
  },
  async pedir_avaliacao_do_proprio(papel) {
    await chamar(sendPostServiceSurvey, { appointmentId: AP_PROPRIO }, papel);
    return estado.efeitos.includes("enviou_whatsapp");
  },
  async pedir_avaliacao_de_colega(papel) {
    await chamar(sendPostServiceSurvey, { appointmentId: AP_COLEGA }, papel);
    return estado.efeitos.includes("enviou_whatsapp");
  },
  async reenviar_avaliacao(papel) {
    estado.surveySentAt = "2031-01-01T12:00:00Z";
    await chamar(sendPostServiceSurvey, { appointmentId: AP_PROPRIO, reenviar: true }, papel);
    return estado.efeitos.includes("enviou_whatsapp");
  },
  async teste_de_voz_por_whatsapp(papel) {
    estado.mensagensGravadas = [];
    await chamar(sendSofiaWhatsAppVoiceTest, { shop_id: LOJA, phone: "11999990000" }, papel);
    return estado.efeitos.includes("sofia_respondeu");
  },
  async previa_de_voz(papel) {
    await chamar(previewVoice, { shopId: LOJA, profile: "premium" }, papel);
    return estado.efeitos.includes("gerou_audio");
  },
  async cancelar_e_devolver(papel) {
    estado.jaCancelado = false;
    estado.devolvidos.clear();
    estado.pagamentos = [{ ...PAGO, id: PAGAMENTO }];
    const r = await cancelarEDevolver(papel);
    return r.ok && r.devolucao === "devolvida" && estado.efeitos.includes("devolveu");
  },
  ver_valor_pago_online_do_proprio: (papel) => verPago(AP_PROPRIO, papel),
  ver_valor_pago_online_de_colega: (papel) => verPago(AP_COLEGA, papel),
  async marcar_conversa_como_lida(papel) {
    await chamar(
      markConversationRead,
      { conversationId: CONVERSA, shopId: LOJA, lastMessageId: MENSAGEM },
      papel,
    );
    return estado.efeitos.includes("update:whatsapp_conversations:unread_count");
  },
  async analisar_conversa_pela_ia(papel) {
    await chamar(
      analyzeContactAI,
      { conversation_id: CONVERSA, shop_id: LOJA, force: true },
      papel,
    );
    return estado.efeitos.includes("gastou_ia");
  },
};

type Acao = { acao: string; item: number; prova?: string; permitido: string[] };
const matriz = JSON.parse(readFileSync("tests/fixtures/matriz-de-papeis.json", "utf8")) as {
  papeis: string[];
  acoes: Acao[];
};

// carrega os módulos falsos uma vez, um de cada vez, antes de qualquer pedido: dois pedidos
// simultâneos importando o mesmo módulo ao mesmo tempo (o loadDeps das funções) podiam
// receber o módulo de verdade no lugar do falso
beforeAll(async () => {
  for (const m of [
    "@/integrations/supabase/client.server",
    "@/lib/atendimento/evolution.server",
    "@/lib/infra/rate-limit.server",
    "@/lib/atendimento/tts.server",
    "@/lib/sofia/sofia-barber.server",
    "@/lib/sofia/ai/ai-router.server",
    "@/lib/agenda/quem-mexe-no-atendimento.server",
    "@/lib/loja/dona-da-loja.server",
  ])
    await import(/* @vite-ignore */ m);
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  expect(supabaseAdmin).toBe(admin);
});

beforeEach(() => {
  estado.efeitos = [];
  estado.inicio = "2026-01-01T12:00:00Z";
  estado.recusaDoBanco = null;
  estado.comandaAberta = { data: [], error: null };
  estado.podeEscrever = true;
  estado.surveySentAt = null;
  estado.statusDoAtendimento = "completed";
  estado.limitePermite = true;
  estado.respostaDoEnvio = { sent: true };
  estado.envioLanca = false;
  estado.devolucaoFalha = false;
  estado.jaCancelado = false;
  estado.reservaAntiga = false;
  estado.repasseARefazer = false;
  estado.devolvidos.clear();
  estado.estornoLanca = null;
  estado.segurarEstorno = null;
  estado.pagamentos = [];
  estado.estornos = [];
  estado.erroDosPagamentos = null;
  estado.logErro.mockReset();
  estado.entreLeituraEMarca = null;
});

describe("matriz de papéis: camada 'servidor'", () => {
  it("cada ação da camada tem a sua prova aqui, e só elas", () => {
    const doServidor = matriz.acoes.filter((a) => a.prova === "servidor").map((a) => a.acao);
    expect(Object.keys(PROVAS_DE_SERVIDOR).sort()).toEqual([...doServidor].sort());
    expect(Object.keys(USUARIO).sort()).toEqual([...matriz.papeis].sort());
  });

  it("papel a papel, a função do servidor chamada direto faz só o que a matriz permite", async () => {
    const divergencias: string[] = [];
    for (const a of matriz.acoes.filter((x) => x.prova === "servidor")) {
      for (const papel of matriz.papeis) {
        estado.efeitos = [];
        estado.surveySentAt = null;
        let aconteceu = false;
        try {
          aconteceu = await PROVAS_DE_SERVIDOR[a.acao]!(papel);
        } catch {
          aconteceu = false;
        }
        const esperado = a.permitido.includes(papel);
        if (aconteceu !== esperado)
          divergencias.push(
            `caso ${a.item}, ${a.acao}, ${papel}: esperado ${esperado ? "permitido" : "negado"}, o servidor ${aconteceu ? "fez" : "negou"}`,
          );
        // recusado não deixa rastro: nada concluído, enviado, gravado ou gerado
        if (!esperado && estado.efeitos.length > 0)
          divergencias.push(`${a.acao}, ${papel}: recusado com efeito ${estado.efeitos.join(",")}`);
      }
    }
    expect(divergencias).toEqual([]);
  });
});

/**
 * O banco falso responde às funções de papel por conjuntos escritos aqui; este teste lê a
 * definição mais nova de cada uma nas migrações e reprova se os papéis divergirem (uma
 * régua mudada no banco não deixa o falso dando verde com a régua antiga).
 */
describe("o banco falso segue a régua das migrações", () => {
  const PAPEL_DO_BANCO: Record<string, string> = {
    owner: "dona_socia",
    admin: "admin",
    manager: "gerente",
    reception: "recepcao",
    professional: "profissional",
  };
  const migracoes = readdirSync("supabase/migrations")
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((f) => readFileSync(`supabase/migrations/${f}`, "utf8"));
  const definicao = (nome: string) => {
    let corpo = "";
    for (const sql of migracoes) {
      const re = new RegExp(`CREATE (?:OR REPLACE )?FUNCTION public\\.${nome}\\(`, "g");
      let m: RegExpExecArray | null;
      while ((m = re.exec(sql))) {
        const fim = sql.indexOf("$$;", m.index);
        const fimFn = sql.indexOf("$function$;", m.index);
        const ate = [fim, fimFn].filter((i) => i > 0).sort((a, b) => a - b)[0]!;
        corpo = sql.slice(m.index, ate);
      }
    }
    expect(corpo, `definição de ${nome}`).not.toBe("");
    return corpo;
  };
  const papeis = (corpo: string) => {
    const achados = new Set<string>();
    for (const m of corpo.matchAll(/role\s*(?:IN\s*\(([^)]*)\)|=\s*'([a-z_]+)')/g)) {
      for (const p of (m[1] ?? `'${m[2]}'`).matchAll(/'([a-z_]+)'/g))
        achados.add(PAPEL_DO_BANCO[p[1]!]!);
    }
    // a dona principal (shops.owner_id) conta como dona
    if (/owner_id\s*=\s*_user_id/.test(corpo)) achados.add("dona");
    return [...achados].sort();
  };

  it("brizu_operador_da_agenda = OPERADOR", () => {
    expect(papeis(definicao("brizu_operador_da_agenda"))).toEqual([...OPERADOR].sort());
  });
  it("is_shop_manager = GERENCIA", () => {
    expect(papeis(definicao("is_shop_manager"))).toEqual([...GERENCIA].sort());
  });
  it("is_shop_staff = EQUIPE", () => {
    expect(papeis(definicao("is_shop_staff"))).toEqual([...EQUIPE].sort());
  });
  it("brizu_dona_da_loja = DONA, principal ou sócia", () => {
    expect(papeis(definicao("brizu_dona_da_loja"))).toEqual([...DONA].sort());
  });
  it("brizu_profissional_do_atendimento = só o profissional, ligado ao atendimento", () => {
    const corpo = definicao("brizu_profissional_do_atendimento");
    expect(papeis(corpo)).toEqual(["profissional"]);
    expect(corpo).toMatch(/p\.id = a\.professional_id/);
    expect(corpo).toMatch(/p\.user_id = _user_id/);
  });
  it("brizu_pode_encerrar vale para todo membro: o falso responde sim a todos eles", () => {
    // com is_shop_staff, o profissional não concluía o próprio atendimento
    const corpo = definicao("brizu_pode_encerrar");
    expect(corpo).toMatch(/public\.is_shop_member\(_shop_id, auth\.uid\(\)\)/);
    expect(corpo).not.toMatch(/is_shop_staff|is_shop_manager/);
  });
});

describe("concluir atendimento: além do papel", () => {
  it("loja em modo leitura (plano vencido) não conclui, nem quem pode", async () => {
    estado.podeEscrever = false;
    const r = await chamar(
      setAppointmentStatusServer,
      { shopId: LOJA, appointmentId: AP_PROPRIO, status: "completed" },
      "dona",
    );
    expect(r).toEqual({ ok: false, code: "READ_ONLY" });
    expect(estado.efeitos).toEqual([]);
  });
});

describe("concluir antes do dia do atendimento (20261124003482)", () => {
  const concluir = (papel: string, adiantar?: boolean) =>
    chamar(
      setAppointmentStatusServer,
      { shopId: LOJA, appointmentId: AP_PROPRIO, status: "completed", adiantar },
      papel,
    );
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2027-01-05T14:59:00Z"), toFake: ["Date"] });
    // 0h05 do dia 6 em Tóquio, onde ainda são 23h59 do dia 5; em UTC, os dois são dia 5
    estado.inicio = "2027-01-05T15:05:00Z";
  });
  afterEach(() => vi.useRealTimers());

  it.each([...OPERADOR])(
    "%s: avisa antes, sem efeito, e conclui depois do aviso",
    async (papel) => {
      expect(await concluir(papel)).toEqual({ ok: false, code: "CONFIRM_EARLY" });
      expect(estado.efeitos).toEqual([]);
      expect(await concluir(papel, true)).toMatchObject({ ok: true, code: "COMPLETED" });
      expect(estado.efeitos).toEqual(["concluiu"]);
    },
  );

  it("virou o dia no estabelecimento: conclui sem aviso", async () => {
    vi.setSystemTime(new Date("2027-01-05T15:00:00Z"));
    expect(await concluir("dona")).toMatchObject({ ok: true, code: "COMPLETED" });
  });

  it("profissional: quem decide é o banco, e a recusa tem código próprio, mesmo pedindo para adiantar", async () => {
    estado.recusaDoBanco = "appointment_day_not_reached";
    expect(await concluir("profissional")).toEqual({ ok: false, code: "DAY_NOT_REACHED" });
    expect(await concluir("profissional", true)).toEqual({ ok: false, code: "DAY_NOT_REACHED" });
    expect(estado.efeitos).toEqual([]);
  });
});

describe("pedido de avaliação: uma vez, só concluído", () => {
  it("atendimento ainda não concluído não pede avaliação", async () => {
    estado.statusDoAtendimento = "confirmed";
    const r = await chamar(sendPostServiceSurvey, { appointmentId: AP_PROPRIO }, "dona");
    expect(r).toEqual({ skipped: "not_completed" });
    expect(estado.efeitos).toEqual([]);
  });

  it("quem já recebeu não recebe de novo sem o reenvio da gerência", async () => {
    estado.surveySentAt = "2031-01-01T12:00:00Z";
    const r = await chamar(sendPostServiceSurvey, { appointmentId: AP_PROPRIO }, "recepcao");
    expect(r).toEqual({ skipped: "already_sent" });
    expect(estado.efeitos).toEqual([]);
  });

  it("a marca é tomada ANTES do envio", async () => {
    await chamar(sendPostServiceSurvey, { appointmentId: AP_PROPRIO }, "recepcao");
    expect(estado.efeitos).toEqual(["update:appointments:survey_sent_at", "enviou_whatsapp"]);
  });
});

describe("pedido de avaliação: corrida e envio incerto", () => {
  // o segundo pedido roda inteiro DEPOIS de o primeiro ler o atendimento e ANTES de ele
  // gravar a marca: o primeiro leu a marca antiga e a troca condicional tem de recusá-lo
  it("dois pedidos ao mesmo tempo enviam uma vez só", async () => {
    estado.entreLeituraEMarca = () =>
      chamar(sendPostServiceSurvey, { appointmentId: AP_PROPRIO }, "dona");
    const primeiro = await chamar(sendPostServiceSurvey, { appointmentId: AP_PROPRIO }, "recepcao");
    expect(primeiro).toEqual({ skipped: "already_sent" });
    expect(estado.efeitos.filter((e) => e === "enviou_whatsapp")).toHaveLength(1);
  });

  it("dois reenvios da gerência ao mesmo tempo enviam uma vez só", async () => {
    estado.surveySentAt = "2031-01-01T12:00:00Z";
    estado.entreLeituraEMarca = () =>
      chamar(sendPostServiceSurvey, { appointmentId: AP_PROPRIO, reenviar: true }, "dona");
    const primeiro = await chamar(
      sendPostServiceSurvey,
      { appointmentId: AP_PROPRIO, reenviar: true },
      "gerente",
    );
    expect(primeiro).toEqual({ skipped: "already_sent" });
    expect(estado.efeitos.filter((e) => e === "enviou_whatsapp")).toHaveLength(1);
  });

  it("envio incerto (send_error) fica marcado: não manda de novo sozinho", async () => {
    estado.respostaDoEnvio = { sent: false, skipped: "send_error" };
    await chamar(sendPostServiceSurvey, { appointmentId: AP_PROPRIO }, "recepcao");
    expect(estado.surveySentAt).not.toBeNull();
  });

  it("envio que lança antes de sair (portão, instância) devolve a marca", async () => {
    estado.envioLanca = true;
    await expect(
      chamar(sendPostServiceSurvey, { appointmentId: AP_PROPRIO }, "recepcao"),
    ).rejects.toThrow("instância indisponível");
    expect(estado.surveySentAt).toBeNull();
  });

  it("devolução da marca que falha não some calada: vai para o log, sem dado do cliente", async () => {
    estado.respostaDoEnvio = { sent: false, skipped: "no_instance" };
    estado.devolucaoFalha = true;
    await chamar(sendPostServiceSurvey, { appointmentId: AP_PROPRIO }, "recepcao");
    expect(estado.logErro).toHaveBeenCalledTimes(1);
    expect(estado.logErro.mock.calls[0]![1]).toEqual({ appointmentId: AP_PROPRIO, code: "57P01" });
  });

  it("envio que certamente não saiu (sem instância) devolve a marca", async () => {
    estado.respostaDoEnvio = { sent: false, skipped: "no_instance" };
    await chamar(sendPostServiceSurvey, { appointmentId: AP_PROPRIO }, "recepcao");
    expect(estado.surveySentAt).toBeNull();
  });
});

describe("prévia de voz: teto por loja", () => {
  it("passado o teto da hora, nem a dona gera áudio", async () => {
    estado.limitePermite = false;
    const r = await chamar(previewVoice, { shopId: LOJA, profile: "premium" }, "dona");
    expect(r).toEqual({ ok: false, error: "Limite de prévias por hora" });
    expect(estado.efeitos).toEqual([]);
  });
});

describe("cancelar e devolver num pedido só", () => {
  beforeEach(() => {
    estado.pagamentos = [{ ...PAGO, id: PAGAMENTO }];
  });

  it("a tela que não espera a resposta não perde a devolução", async () => {
    let soltar = () => {};
    estado.segurarEstorno = new Promise<void>((ok) => (soltar = ok));
    // a aba fechou: ninguém espera este pedido
    void cancelarEDevolver("dona");
    await vi.waitFor(() => expect(estado.efeitos).toEqual(["cancelou"]));
    soltar();
    await vi.waitFor(() => expect(estado.efeitos).toEqual(["cancelou", "devolveu"]));
    expect([...estado.devolvidos.values()]).toEqual([1500]);
  });

  it("o mesmo pedido de novo, em seguida ou ao mesmo tempo, não devolve duas vezes", async () => {
    const [a, b] = await Promise.all([cancelarEDevolver("dona"), cancelarEDevolver("dona")]);
    expect([a.devolucao, b.devolucao].filter(Boolean)).toEqual(["devolvida"]);
    expect(await cancelarEDevolver("dona")).toMatchObject({ ok: true, idempotentHit: true });
    // e a chave é do atendimento com o pagamento: nem outro caminho repetido reservaria de novo
    expect([...estado.devolvidos.keys()]).toEqual([`cancelamento:${AP_PROPRIO}:${PAGAMENTO}`]);
    expect(estado.efeitos.filter((e) => e === "devolveu")).toHaveLength(1);
  });

  it("devolução que falha: continua cancelado, diz que falhou e fica no log com o atendimento", async () => {
    estado.estornoLanca = new Error("REFUND_PROVIDER_UNAVAILABLE");
    expect(await cancelarEDevolver("dona")).toMatchObject({ ok: true, devolucao: "falhou" });
    expect(estado.efeitos).toEqual(["cancelou"]);
    expect(estado.logErro).toHaveBeenCalledWith(
      expect.any(String),
      estado.estornoLanca,
      expect.objectContaining({ appointmentId: AP_PROPRIO, pagamentoId: PAGAMENTO }),
    );
  });

  it("pagamento de outro atendimento, ou valor diferente do que a pessoa leu: não cancela nem devolve", async () => {
    const outro = "77777777-7777-4777-8777-777777777777";
    expect(await cancelarEDevolver("dona", outro)).toEqual({ ok: false, code: "PAYMENT_CHANGED" });
    estado.pagamentos = [
      { ...PAGO, id: PAGAMENTO, status: "PARTIALLY_REFUNDED", refunded_cents: 400 },
    ];
    expect(await cancelarEDevolver("dona_socia")).toEqual({ ok: false, code: "PAYMENT_CHANGED" });
    expect(estado.efeitos).toEqual([]);
  });

  it("o valor de uma devolução que falhou ainda está com o Brizu: não cancela e diz por quê", async () => {
    estado.repasseARefazer = true;
    expect(await cancelarEDevolver("dona")).toEqual({ ok: false, code: "REFUND_TRANSFER_PENDING" });
    expect(estado.efeitos).toEqual([]);
  });

  it("a reserva deste cancelamento já existia: não cancela, não pede à Stripe e diz por quê", async () => {
    estado.reservaAntiga = true;
    expect(await cancelarEDevolver("dona")).toEqual({
      ok: false,
      code: "REFUND_ALREADY_REQUESTED",
    });
    expect(estado.efeitos).toEqual([]);
  });

  it("diz se sobrou comanda aberta; a leitura que falha não esconde o cancelamento", async () => {
    expect(await cancelarEDevolver("dona")).toMatchObject({ ok: true, comandaAberta: false });
    estado.comandaAberta = { data: [{ id: "com-1" }], error: null };
    expect(await cancelarEDevolver("dona")).toMatchObject({ ok: true, comandaAberta: true });
    estado.comandaAberta = { data: null, error: { message: "caiu" } };
    expect(await cancelarEDevolver("dona")).toMatchObject({ ok: true, comandaAberta: false });
    expect(estado.logErro).toHaveBeenCalledWith(
      expect.stringContaining("comanda"),
      { message: "caiu" },
      { appointmentId: AP_PROPRIO },
    );
  });

  it("devolver sem cancelar é pedido inválido", async () => {
    await expect(
      chamar(
        setAppointmentStatusServer,
        {
          shopId: LOJA,
          appointmentId: AP_PROPRIO,
          status: "confirmed",
          devolver: { pagamentoId: PAGAMENTO, saldoCentavos: 1500 },
        },
        "dona",
      ),
    ).rejects.toThrow("devolver só ao cancelar");
    expect(estado.efeitos).toEqual([]);
  });
});

describe("valor pago online antes de cancelar", () => {
  const pedido = { shopId: LOJA, appointmentId: AP_PROPRIO };

  it("o id do pagamento, que serve para estornar, vai só para a dona e a sócia", async () => {
    estado.pagamentos = [PAGO];
    for (const papel of ["admin", "gerente", "recepcao", "profissional"]) {
      expect(await chamar(pagoDoAtendimento, pedido, papel), papel).toEqual({
        ok: true,
        pago: { saldoCentavos: 1500, pagamentoId: null },
      });
    }
    for (const papel of ["dona", "dona_socia"]) {
      expect(await chamar(pagoDoAtendimento, pedido, papel), papel).toEqual({
        ok: true,
        pago: { saldoCentavos: 1500, pagamentoId: "pag-1" },
      });
    }
  });

  it("o valor é o saldo ainda não devolvido; sem saldo não há pergunta", async () => {
    estado.pagamentos = [{ ...PAGO, status: "PARTIALLY_REFUNDED", refunded_cents: 400 }];
    expect(await chamar(pagoDoAtendimento, pedido, "dona")).toMatchObject({
      pago: { saldoCentavos: 1100 },
    });
    for (const linha of [
      { ...PAGO, status: "REFUNDED", refunded_cents: 1500 },
      { ...PAGO, status: "PROCESSING" },
      { ...PAGO, status: "CHARGEBACK" },
    ]) {
      estado.pagamentos = [linha];
      expect(await chamar(pagoDoAtendimento, pedido, "dona"), linha.status).toEqual({
        ok: true,
        pago: null,
      });
    }
  });

  it("estorno já pedido e ainda aberto sai do valor: é o que a reserva do banco aceita", async () => {
    estado.pagamentos = [PAGO];
    estado.estornos = [
      { payment_id: "pag-1", status: "RESERVED", amount_cents: 300 },
      { payment_id: "pag-1", status: "PENDING", amount_cents: 200 },
      // terminados: o que saiu já está em refunded_cents, o que falhou não saiu
      { payment_id: "pag-1", status: "SUCCEEDED", amount_cents: 700 },
      { payment_id: "pag-1", status: "FAILED", amount_cents: 700 },
      { payment_id: "outro", status: "PENDING", amount_cents: 700 },
    ];
    expect(await chamar(pagoDoAtendimento, pedido, "dona")).toMatchObject({
      pago: { saldoCentavos: 1000 },
    });
    estado.estornos = [{ payment_id: "pag-1", status: "PENDING", amount_cents: 1500 }];
    expect(await chamar(pagoDoAtendimento, pedido, "dona")).toEqual({ ok: true, pago: null });
  });

  it("leitura que falha não vira 'não há pagamento'", async () => {
    estado.erroDosPagamentos = { message: "fora do ar" };
    await expect(chamar(pagoDoAtendimento, pedido, "dona")).rejects.toThrow("fora do ar");
    await expect(
      chamar(pagoDoMeuAgendamento, { appointmentId: AP_PROPRIO }, "sem_papel"),
    ).rejects.toThrow("fora do ar");
  });

  it("o cliente lê só o valor do próprio agendamento; a equipe não passa por essa porta", async () => {
    estado.pagamentos = [PAGO];
    expect(await chamar(pagoDoMeuAgendamento, { appointmentId: AP_PROPRIO }, "sem_papel")).toEqual({
      ok: true,
      saldoCentavos: 1500,
    });
    for (const papel of ["recepcao", "profissional", "profissional_outra_loja"]) {
      expect(
        await chamar(pagoDoMeuAgendamento, { appointmentId: AP_PROPRIO }, papel),
        papel,
      ).toEqual({ ok: false });
    }
  });
});
