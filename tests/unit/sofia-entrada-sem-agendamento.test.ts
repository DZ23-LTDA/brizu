/**
 * F26, etapa 5, fatia B: loja com o WhatsApp no plano, mas com a agenda ou o
 * agendamento online bloqueados (inclui a carência). A Sofia não chama a IA:
 * responde a frase neutra no máximo UMA vez por conversa a cada 24 h e passa a
 * conversa para a equipe (human_requested, que aparece no Atendimento). Sem
 * WhatsApp no plano, segue calada.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  liberado: {} as Record<string, boolean>,
  envios: [] as Array<{ shopId: string; para: string; texto: string }>,
  envioFalha: false,
  envioIncerto: false,
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/sofia/ai/ai-router.server", () => ({
  getModelForTask: vi.fn(),
  getProviderChain: vi.fn(() => {
    throw new Error("a IA não pode ser chamada na loja sem agendamento");
  }),
}));
vi.mock("@/lib/atendimento/evolution.server", () => ({
  sendTextForShop: vi.fn(
    async (
      shopId: string,
      para: string,
      texto: string,
      opcoes?: { antesDoPost?: () => Promise<string | null> },
    ) => {
      const pulo = await opcoes?.antesDoPost?.();
      if (pulo) return { sent: false, skipped: pulo };
      estado.envios.push({ shopId, para, texto });
      if (estado.envioIncerto) return { sent: false, skipped: "send_error" };
      return estado.envioFalha
        ? { sent: false, skipped: "provider_not_configured" }
        : { sent: true, externalId: `ext-${estado.envios.length}` };
    },
  ),
}));

import { NINGUEM_RESPONDEU } from "@/lib/atendimento/aviso-de-envio";
import { MENSAGEM_LOJA_SEM_AGENDAMENTO } from "@/lib/atendimento/ficha-pelo-whatsapp.server";
import { sofiaBarberReply } from "@/lib/sofia/sofia-barber.server";
import { PULO_FORA_DO_PRAZO } from "@/lib/sofia/sofia-prazo";
import {
  JANELA_DO_AVISO_MS,
  PULO_CONFERENCIA_FALHOU,
  PULO_JA_AVISADA,
  PULO_SEM_REGISTRO,
  responderLojaSemAgendamento,
} from "@/lib/sofia/sofia-entrada-sem-agendamento.server";

const TELEFONE = "5511988887777";
let seq = 0;

function montar(opcoes: { erros?: Record<string, { message: string }> } = {}) {
  seq = 0;
  estado.sb = makeSupabaseMock(
    {
      shops: [{ id: "loja-1", name: "Studio X", ai_auto_reply_enabled: true }],
      shop_secrets: [],
      whatsapp_conversations: [
        {
          id: "conv-1",
          shop_id: "loja-1",
          phone: TELEFONE,
          contact_name: null,
          ai_paused_until: null,
          status: "open",
          assigned_to: null,
          client_id: null,
          human_requested: false,
        },
      ],
      whatsapp_messages: [],
    },
    {
      gravar: true,
      erros: opcoes.erros,
      padroes: { whatsapp_messages: { created_at: new Date().toISOString() } },
      rpc: {
        rate_limit_check: () => [{ allowed: true, current_count: 1, retry_after: 0 }],
        brizu_numero_bloqueado: () => ({ data: false, error: null }),
        brizu_recurso_liberado: (args) => ({
          data: estado.liberado[(args as { _feature: string })._feature],
          error: null,
        }),
      },
    },
  );
}

/** o cliente manda uma mensagem: entra na conversa e devolve o id dela */
function chegou(texto: string): string {
  seq += 1;
  const id = `m-${seq}`;
  estado.sb!.tabelas.whatsapp_messages.push({
    id,
    conversation_id: "conv-1",
    shop_id: "loja-1",
    direction: "inbound",
    body: texto,
    media_type: null,
    external_id: null,
    status: "received",
    created_at: new Date(Date.now() + seq).toISOString(),
  });
  return id;
}

const conversa = () =>
  estado.sb!.tabelas.whatsapp_conversations.find((c) => c.id === "conv-1") as Record<
    string,
    unknown
  >;
const frasesQueSairam = () =>
  estado.sb!.tabelas.whatsapp_messages.filter(
    (m) => m.direction === "outbound" && m.body === MENSAGEM_LOJA_SEM_AGENDAMENTO,
  );

beforeEach(() => {
  estado.liberado = { whatsapp: true, agenda: false, link_agendamento: true };
  estado.envios = [];
  estado.envioFalha = false;
  estado.envioIncerto = false;
  montar();
});

describe("loja sem agendamento, com WhatsApp no plano", () => {
  it("três mensagens seguidas recebem a frase neutra UMA vez e a conversa vai para a equipe", async () => {
    const r1 = await sofiaBarberReply("loja-1", "conv-1", chegou("oi, quero marcar"));
    expect(r1).toEqual({ ok: true, text: MENSAGEM_LOJA_SEM_AGENDAMENTO });
    expect(conversa().human_requested).toBe(true);
    expect((await sofiaBarberReply("loja-1", "conv-1", chegou("amanhã?"))).skipped).toBe(
      "human_requested",
    );
    expect((await sofiaBarberReply("loja-1", "conv-1", chegou("alô?"))).skipped).toBe(
      "human_requested",
    );
    expect(estado.envios).toEqual([
      { shopId: "loja-1", para: TELEFONE, texto: MENSAGEM_LOJA_SEM_AGENDAMENTO },
    ]);
    expect(frasesQueSairam()).toHaveLength(1);
    expect(frasesQueSairam()[0].status).toBe("sent");
  });

  it("a frase é neutra: nada de plano, pagamento ou assinatura", () => {
    expect(MENSAGEM_LOJA_SEM_AGENDAMENTO).not.toMatch(/plano|pag|assinat|cobran|venc/i);
  });

  it("vale também na carência (agendamento online pausado)", async () => {
    estado.liberado = { whatsapp: true, agenda: true, link_agendamento: false };
    const r = await sofiaBarberReply("loja-1", "conv-1", chegou("oi"));
    expect(r.ok).toBe(true);
    expect(estado.envios).toHaveLength(1);
  });

  it("a equipe desmarca a conversa: dentro de 24 h a frase não se repete, mas a conversa volta para a equipe", async () => {
    await sofiaBarberReply("loja-1", "conv-1", chegou("oi"));
    conversa().human_requested = false;
    const r = await sofiaBarberReply("loja-1", "conv-1", chegou("e aí?"));
    expect(r).toEqual({ ok: false, skipped: PULO_JA_AVISADA });
    expect(estado.envios).toHaveLength(1);
    expect(conversa().human_requested).toBe(true);
  });

  it("passadas 24 h, a frase pode sair de novo", async () => {
    await sofiaBarberReply("loja-1", "conv-1", chegou("oi"));
    conversa().human_requested = false;
    const depois = new Date(Date.now() + JANELA_DO_AVISO_MS + 60_000);
    const r = await responderLojaSemAgendamento("loja-1", "conv-1", TELEFONE, depois);
    expect(r.ok).toBe(true);
    expect(estado.envios).toHaveLength(2);
  });

  it("envio que falhou não conta na janela: a conversa vai para a equipe e uma nova mensagem ainda recebe a frase", async () => {
    estado.envioFalha = true;
    const r1 = await sofiaBarberReply("loja-1", "conv-1", chegou("oi"));
    expect(r1).toEqual({
      ok: false,
      skipped: "provider_not_configured",
      text: MENSAGEM_LOJA_SEM_AGENDAMENTO,
    });
    expect(conversa().human_requested).toBe(true);
    expect(frasesQueSairam()[0].status).toBe("failed");
    estado.envioFalha = false;
    conversa().human_requested = false;
    const r2 = await sofiaBarberReply("loja-1", "conv-1", chegou("tem alguém?"));
    expect(r2.ok).toBe(true);
    expect(estado.envios).toHaveLength(2);
  });

  it("envio incerto (pedido saiu sem confirmação): a linha fica 'queued' com confirmação pendente e conta na janela", async () => {
    estado.envioIncerto = true;
    const r1 = await sofiaBarberReply("loja-1", "conv-1", chegou("oi"));
    expect(r1).toEqual({ ok: false, skipped: "send_error", text: MENSAGEM_LOJA_SEM_AGENDAMENTO });
    expect(frasesQueSairam()[0].status).toBe("queued");
    expect(frasesQueSairam()[0].error).toBe("delivery_confirmation_pending:send_error");
    estado.envioIncerto = false;
    conversa().human_requested = false;
    const r2 = await sofiaBarberReply("loja-1", "conv-1", chegou("tem alguém?"));
    expect(r2).toEqual({ ok: false, skipped: PULO_JA_AVISADA });
    expect(estado.envios).toHaveLength(1);
  });

  it("dois itens ao mesmo tempo: a reserva atômica deixa só um enviar", async () => {
    const [a, b] = await Promise.all([
      responderLojaSemAgendamento("loja-1", "conv-1", TELEFONE),
      responderLojaSemAgendamento("loja-1", "conv-1", TELEFONE),
    ]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect([a, b].find((r) => !r.ok)).toEqual({ ok: false, skipped: PULO_JA_AVISADA });
    expect(estado.envios).toHaveLength(1);
    expect(frasesQueSairam()).toHaveLength(1);
  });

  it("atendente assumiu ou fechou a conversa durante a conferência: a reserva falha e nada sai", async () => {
    for (const mudar of [
      () => (conversa().assigned_to = "func-1"),
      () => (conversa().status = "closed"),
    ]) {
      montar();
      mudar();
      const r = await responderLojaSemAgendamento("loja-1", "conv-1", TELEFONE);
      expect(r).toEqual({ ok: false, skipped: PULO_JA_AVISADA });
      expect(conversa().human_requested).toBe(false);
    }
    expect(estado.envios).toEqual([]);
  });

  it("a saída é gravada ANTES do envio: sem conseguir gravar, não envia (a conversa já está com a equipe)", async () => {
    montar({ erros: { "whatsapp_messages.insert": { message: "caiu" } } });
    const r = await responderLojaSemAgendamento("loja-1", "conv-1", TELEFONE);
    expect(r).toEqual({ ok: false, skipped: PULO_SEM_REGISTRO });
    expect(estado.envios).toEqual([]);
    expect(conversa().human_requested).toBe(true);
  });

  it("enviou mas não atualizou o status: a linha fica 'queued', conta na janela e nada é reenviado", async () => {
    montar({ erros: { "whatsapp_messages.update": { message: "caiu" } } });
    expect((await responderLojaSemAgendamento("loja-1", "conv-1", TELEFONE)).ok).toBe(true);
    expect(frasesQueSairam()[0].status).toBe("queued");
    conversa().human_requested = false;
    const r = await responderLojaSemAgendamento("loja-1", "conv-1", TELEFONE);
    expect(r).toEqual({ ok: false, skipped: PULO_JA_AVISADA });
    expect(estado.envios).toHaveLength(1);
  });

  it("sem conseguir conferir a janela, não envia nem marca a conversa: a nova tentativa da fila responde", async () => {
    montar({ erros: { "whatsapp_messages.select": { message: "caiu" } } });
    const r = await responderLojaSemAgendamento("loja-1", "conv-1", TELEFONE);
    expect(r).toEqual({ ok: false, skipped: PULO_CONFERENCIA_FALHOU });
    expect(estado.envios).toEqual([]);
    expect(conversa().human_requested).toBe(false);
  });

  it("R50: fora do prazo não reserva a conversa nem envia a frase", async () => {
    const noPrazo = vi.fn(async () => false);
    const r = await responderLojaSemAgendamento("loja-1", "conv-1", TELEFONE, new Date(), noPrazo);
    expect(r).toEqual({ ok: false, skipped: PULO_FORA_DO_PRAZO });
    expect(estado.envios).toEqual([]);
    expect(conversa().human_requested).toBe(false);
    // e o item da fila passa o prazo adiante pela Sofia
    const viaSofia = await sofiaBarberReply("loja-1", "conv-1", chegou("oi"), noPrazo);
    expect(viaSofia).toEqual({ ok: false, skipped: PULO_FORA_DO_PRAZO });
    expect(estado.envios).toEqual([]);
  });

  it.each([
    ["a vez do item vence", async (modo?: string) => modo !== "confirmar"],
    [
      "a conferência do prazo dá erro",
      async (modo?: string) => {
        if (modo === "confirmar") throw new Error("banco fora");
        return true;
      },
    ],
  ])(
    "%s antes do POST: nada sai, a equipe vê que ninguém respondeu, e não há reenvio",
    async (_caso, noPrazo) => {
      const mensagem = chegou("oi");
      const r = await sofiaBarberReply("loja-1", "conv-1", mensagem, noPrazo);
      expect(r).toMatchObject({ ok: false, skipped: PULO_FORA_DO_PRAZO });
      expect(estado.envios).toEqual([]);
      // na fila da equipe, com a frase marcada como não enviada
      expect(conversa()).toMatchObject({ human_requested: true });
      expect(
        estado.sb!.tabelas.whatsapp_messages!.filter((m) => m.direction === "outbound"),
      ).toMatchObject([{ status: "failed", error: NINGUEM_RESPONDEU }]);
      // a próxima passada do mesmo item termina (pulo terminal da fila), sem enviar
      const deNovo = await sofiaBarberReply("loja-1", "conv-1", mensagem);
      expect(deNovo).toEqual({ ok: false, skipped: "human_requested" });
      expect(estado.envios).toEqual([]);
    },
  );

  it("sem conseguir reservar a conversa, não envia (a fila tenta de novo)", async () => {
    montar({ erros: { "whatsapp_conversations.update": { message: "caiu" } } });
    const r = await responderLojaSemAgendamento("loja-1", "conv-1", TELEFONE);
    expect(r).toEqual({ ok: false, skipped: PULO_CONFERENCIA_FALHOU });
    expect(estado.envios).toEqual([]);
  });

  it("IA desligada, humano atribuído ou conversa fechada: nada sai", async () => {
    const casos: Array<[string, () => void]> = [
      ["ai_disabled", () => (estado.sb!.tabelas.shops[0].ai_auto_reply_enabled = false)],
      ["human_assigned", () => (conversa().assigned_to = "func-1")],
      ["conv_closed", () => (conversa().status = "closed")],
    ];
    for (const [pulo, preparar] of casos) {
      montar();
      preparar();
      expect((await sofiaBarberReply("loja-1", "conv-1", chegou("oi"))).skipped, pulo).toBe(pulo);
    }
    expect(estado.envios).toEqual([]);
  });

  it("sem WhatsApp no plano, a Sofia segue calada", async () => {
    estado.liberado = { whatsapp: false, agenda: false, link_agendamento: false };
    expect((await sofiaBarberReply("loja-1", "conv-1", chegou("oi"))).skipped).toBe("plan_vitrine");
    expect(estado.envios).toEqual([]);
    expect(conversa().human_requested).toBe(false);
  });
});
