/**
 * R50: a resposta da Sofia só sai até 15 min depois do recebimento. O claim não
 * basta (o modelo pode levar minutos): o item da fila confere o prazo no banco
 * logo antes de enviar, e fora do prazo nada sai, mesmo com a vez válida.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  pedidos: 0,
  bloqueio: { data: false as boolean | null, error: null as null | { message: string } },
  enviados: [] as string[],
  // o cliente respondeu "sim" a uma proposta de cancelar um ou mais horários
  cancelarAntes: false,
  vezesQueCancela: 1,
  audios: 0,
  cancelamento: { ok: true } as Record<string, unknown>,
  cancelou: 0,
  // R50 lote 4a: o envio do texto ou do áudio volta com este motivo (não sai)
  textoFalha: null as string | null,
  audioFalha: null as string | null,
  semVoz: false,
}));

// horários que podem ser de quem usava o número antes (3278): o que o teste puser aqui some
const ocultos = vi.hoisted(() => new Set<string>());
vi.mock("@/lib/horario/horario-a-conferir.server", () => ({
  horariosAConferir: async () => ocultos,
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/sofia/ai/ai-router.server", () => ({
  getModelForTask: vi.fn(() => ({})),
  getProviderChain: vi.fn(() => [{ id: "openai", apiKey: "x", models: { fast: "m" } }]),
}));
vi.mock("ai", async (original) => ({
  ...(await original<typeof import("ai")>()),
  generateText: vi.fn(async () => {
    estado.pedidos += 1;
    return {
      text: "Tenho horário amanhã às 10h.",
      steps: [],
      toolResults: [],
      finishReason: "stop",
    };
  }),
}));
vi.mock("@/lib/atendimento/evolution.server", async (original) => ({
  ...(await original<typeof import("@/lib/atendimento/evolution.server")>()),
  // como o envio de verdade: a reconferência da reserva roda logo antes do POST
  sendTextForShop: vi.fn(
    async (
      _loja: string,
      _para: string,
      texto: string,
      opcoes?: { antesDoPost?: () => Promise<string | null> },
    ) => {
      const pulo = opcoes?.antesDoPost ? await opcoes.antesDoPost() : null;
      if (pulo) return { sent: false, skipped: pulo };
      if (estado.textoFalha) return { sent: false, skipped: estado.textoFalha };
      estado.enviados.push(texto);
      return { sent: true, externalId: "ext-1" };
    },
  ),
  sendAudioForShop: vi.fn(
    async (
      _loja: string,
      _para: string,
      _audio: string,
      _finalidade: unknown,
      antesDoPost?: () => Promise<string | null>,
    ) => {
      const pulo = antesDoPost ? await antesDoPost() : null;
      if (pulo) return { sent: false, skipped: pulo };
      if (estado.audioFalha) return { sent: false, skipped: estado.audioFalha };
      estado.audios += 1;
      return { sent: true };
    },
  ),
}));
vi.mock("@/lib/atendimento/tts.server", () => ({
  generateSpeechBase64: vi.fn(async () =>
    estado.semVoz ? null : { base64: "voz", mimetype: "audio/mpeg" },
  ),
}));
vi.mock("@/lib/sofia/sofia-agenda-do-cliente.server", async (original) => ({
  ...(await original<typeof import("@/lib/sofia/sofia-agenda-do-cliente.server")>()),
  agirPelaProposta: vi.fn(async () => {
    estado.cancelou += 1;
    return estado.cancelamento;
  }),
}));
vi.mock("@/lib/atendimento/ficha-pelo-whatsapp.server", async (original) => ({
  ...(await original<typeof import("@/lib/atendimento/ficha-pelo-whatsapp.server")>()),
  // o vínculo da conversa com a ficha segue valendo
  vinculoQueVale: vi.fn(async (_loja: string, _conversa: string, _fone: string, id: unknown) => id),
  fichaPeloWhatsApp: vi.fn(async () => ({
    ficha: null,
    nacional: "11988887777",
    podeCriar: false,
    ambiguo: false,
    erro: null,
  })),
}));

import { sofiaBarberReply } from "@/lib/sofia/sofia-barber.server";
import { PULO_FORA_DO_PRAZO, type ModoDoPrazo } from "@/lib/sofia/sofia-prazo";
import { AVISO_RESPOSTA_SEM_REGISTRO } from "@/lib/sofia/sofia-registro-do-envio.server";

const HORARIOS = [1, 2].map((n) => ({
  id: `00000000-0000-4000-8000-00000000000${n}`,
  shop_id: "loja-1",
  client_id: "ficha-1",
  status: "confirmed",
  service_id: "corte",
  professional_id: "pro-1",
  starts_at: "2099-01-02T13:00:00.000Z",
  ends_at: "2099-01-02T13:30:00.000Z",
}));

function montar(
  loja: Record<string, unknown> = {},
  erros?: Record<string, { message: string; code?: string }>,
) {
  estado.sb = makeSupabaseMock(
    {
      shops: [
        {
          id: "loja-1",
          name: "Studio X",
          timezone: "America/Sao_Paulo",
          ai_auto_reply_enabled: true,
          ...loja,
        },
      ],
      shop_secrets: [],
      whatsapp_conversations: [
        {
          id: "conv-1",
          shop_id: "loja-1",
          phone: "5511988887777",
          contact_name: "Ana",
          ai_paused_until: null,
          status: "open",
          assigned_to: null,
          client_id: estado.cancelarAntes ? "ficha-1" : null,
          human_requested: false,
          priority: "normal",
        },
      ],
      whatsapp_messages: [
        {
          id: "m-1",
          conversation_id: "conv-1",
          shop_id: "loja-1",
          direction: "inbound",
          body: estado.cancelarAntes ? "sim" : "tem horário amanhã?",
          media_type: null,
          external_id: null,
          created_at: "2026-12-02T10:00:00.000Z",
        },
      ],
      appointments: estado.cancelarAntes ? structuredClone(HORARIOS) : [],
      services: [],
      professionals: [],
      brizu_horarios_especiais: [],
      business_hours: [],
      barber_schedule_blocks: [],
      whatsapp_message_logs: [],
      integration_logs: [],
    },
    {
      rpc: {
        rate_limit_check: () => [{ allowed: true, current_count: 1, retry_after: 0 }],
        brizu_numero_bloqueado: () => estado.bloqueio,
        brizu_recurso_liberado: () => ({ data: true, error: null }),
        brizu_sofia_proposta_consumir: () => [
          {
            situacao: "liberada",
            itens: HORARIOS.slice(0, estado.vezesQueCancela).map((h) => ({
              acao: "cancelar",
              agendamento: h.id,
              servico: h.service_id,
              profissional: h.professional_id,
              de: h.starts_at,
            })),
          },
        ],
      },
      gravar: true,
      erros,
    },
  );
}

const respostasDaSofia = () =>
  estado.sb!.tabelas.whatsapp_messages!.filter((m) => m.direction === "outbound");

beforeEach(() => {
  estado.pedidos = 0;
  estado.bloqueio = { data: false, error: null };
  estado.enviados.length = 0;
  estado.cancelarAntes = false;
  estado.vezesQueCancela = 1;
  estado.audios = 0;
  estado.cancelamento = { ok: true };
  estado.cancelou = 0;
  estado.textoFalha = null;
  estado.audioFalha = null;
  estado.semVoz = false;
  montar();
});

describe("R50 lote 4a: texto incerto e áudio que não sai", () => {
  it("o texto pode ter saído (send_error) e o áudio é recusado: a falha é incerta (a reserva fica)", async () => {
    montar({ ai_voice_enabled: true, ai_voice_mode: "audio_plus_text" });
    estado.textoFalha = "send_error";
    estado.audioFalha = "envio_recusado:Evolution 400";
    const r = await sofiaBarberReply(
      "loja-1",
      "conv-1",
      "m-1",
      vi.fn(async () => true),
    );
    expect(r).toMatchObject({ ok: false, skipped: "send_error" });
  });

  it("o texto pode ter saído e a voz não foi gerada: a falha é incerta", async () => {
    montar({ ai_voice_enabled: true, ai_voice_mode: "audio_plus_text" });
    estado.textoFalha = "send_error";
    estado.semVoz = true;
    const r = await sofiaBarberReply(
      "loja-1",
      "conv-1",
      "m-1",
      vi.fn(async () => true),
    );
    expect(r).toMatchObject({ ok: false, skipped: "send_error" });
  });

  it("o texto certamente não saiu e o áudio é recusado: a falha é a do áudio (a reserva solta)", async () => {
    montar({ ai_voice_enabled: true, ai_voice_mode: "audio_plus_text" });
    estado.textoFalha = "envio_recusado";
    estado.audioFalha = "envio_recusado:Evolution 400";
    const r = await sofiaBarberReply(
      "loja-1",
      "conv-1",
      "m-1",
      vi.fn(async () => true),
    );
    expect(r).toMatchObject({ ok: false, skipped: "envio_recusado:Evolution 400" });
  });
});

describe("número bloqueado conferido de novo na hora de responder (3436)", () => {
  it.each([
    [{ data: null, error: { message: "fora do ar" } }, "teto_da_ia_indisponivel"],
    [{ data: true, error: null }, "numero_bloqueado"],
  ])("%o: nada vai ao modelo nem sai (%s)", async (resposta, pulo) => {
    estado.bloqueio = resposta;
    const r = await sofiaBarberReply("loja-1", "conv-1", "m-1");
    expect(r).toMatchObject({ ok: false, skipped: pulo });
    expect(estado.pedidos).toBe(0);
    expect(estado.enviados).toHaveLength(0);
  });
});

describe("prazo de 15 min conferido na hora do envio (R50)", () => {
  it("fora do prazo: o modelo já respondeu, mas nada sai e nada é gravado como enviado", async () => {
    const noPrazo = vi.fn(async () => false);
    const r = await sofiaBarberReply("loja-1", "conv-1", "m-1", noPrazo);
    expect(r).toMatchObject({ ok: false, skipped: PULO_FORA_DO_PRAZO });
    expect(estado.pedidos).toBe(1);
    expect(noPrazo).toHaveBeenCalledTimes(1);
    expect(estado.enviados).toEqual([]);
    expect(respostasDaSofia()).toEqual([]);
  });

  it("no prazo: confere uma vez, logo antes do envio, e a resposta sai", async () => {
    const noPrazo = vi.fn(async () => true);
    const r = await sofiaBarberReply("loja-1", "conv-1", "m-1", noPrazo);
    expect(r.ok).toBe(true);
    expect(noPrazo).toHaveBeenCalledTimes(1);
    expect(estado.enviados).toEqual(["Tenho horário amanhã às 10h."]);
  });

  it("chamada manual (sem item da fila): não há prazo e a resposta sai", async () => {
    const r = await sofiaBarberReply("loja-1", "conv-1", "m-1");
    expect(r.ok).toBe(true);
    expect(estado.enviados).toHaveLength(1);
  });

  it("a conferência que falha (banco fora) não envia: o erro vai para a fila tentar de novo", async () => {
    const noPrazo = vi.fn(async () => {
      throw new Error("caiu");
    });
    await expect(sofiaBarberReply("loja-1", "conv-1", "m-1", noPrazo)).rejects.toThrow("caiu");
    expect(estado.enviados).toEqual([]);
  });

  it("ação na agenda: fora do prazo, o 'sim' nem cancela e a resposta não sai", async () => {
    estado.cancelarAntes = true;
    montar();
    const noPrazo = vi.fn(async () => false);
    const r = await sofiaBarberReply("loja-1", "conv-1", "m-1", noPrazo);
    expect(estado.cancelou).toBe(0);
    expect(r).toMatchObject({ ok: false, skipped: PULO_FORA_DO_PRAZO });
    expect(estado.enviados).toEqual([]);
  });

  it("ação que FALHOU no prazo não libera o envio: o prazo é conferido de novo e vence", async () => {
    estado.cancelarAntes = true;
    montar();
    estado.cancelamento = { ok: false, error: "nao_encontrado" };
    const noPrazo = vi.fn(async () => noPrazo.mock.calls.length <= 2);
    const r = await sofiaBarberReply("loja-1", "conv-1", "m-1", noPrazo);
    expect(estado.cancelou).toBe(1);
    expect(noPrazo).toHaveBeenCalledTimes(3);
    expect(r).toMatchObject({ ok: false, skipped: PULO_FORA_DO_PRAZO });
    expect(estado.enviados).toEqual([]);
  });

  it("ação FEITA no prazo libera a resposta que a confirma, mesmo se o prazo vencer depois", async () => {
    estado.cancelarAntes = true;
    montar();
    // no prazo antes de cancelar; depois o prazo vence, mas a vez segue desta
    // tentativa: a confirmação (modo "confirmar") passa
    const noPrazo = vi.fn(async (modo?: ModoDoPrazo) =>
      modo === "confirmar" ? true : noPrazo.mock.calls.length <= 2,
    );
    const r = await sofiaBarberReply("loja-1", "conv-1", "m-1", noPrazo);
    expect(estado.cancelou).toBe(1);
    expect(noPrazo.mock.calls).toEqual([["agir"], ["agir"], ["confirmar"]]);
    expect(r.ok).toBe(true);
    expect(estado.enviados).toHaveLength(1);
  });

  it("ação feita no prazo, mas outro worker assumiu a vez: a confirmação NÃO sai (ele responde)", async () => {
    estado.cancelarAntes = true;
    montar();
    const noPrazo = vi.fn(async (modo?: ModoDoPrazo) => modo !== "confirmar");
    const r = await sofiaBarberReply("loja-1", "conv-1", "m-1", noPrazo);
    expect(estado.cancelou).toBe(1);
    expect(noPrazo.mock.calls).toEqual([["agir"], ["agir"], ["confirmar"]]);
    expect(r).toMatchObject({ ok: false, skipped: PULO_FORA_DO_PRAZO });
    expect(estado.enviados).toEqual([]);
  });

  it("segunda ação depois do prazo não acontece, e a confirmação da primeira sai", async () => {
    estado.cancelarAntes = true;
    estado.vezesQueCancela = 2;
    montar();
    // 1ª ação no prazo; a 2ª já passou do prazo; a vez segue desta tentativa
    const noPrazo = vi.fn(async (modo?: ModoDoPrazo) => modo !== "agir_apos_acao");
    const r = await sofiaBarberReply("loja-1", "conv-1", "m-1", noPrazo);
    expect(estado.cancelou).toBe(1);
    expect(noPrazo.mock.calls).toEqual([["agir"], ["agir"], ["agir_apos_acao"], ["confirmar"]]);
    expect(estado.enviados[0]).toContain("Não deu tempo de seguir com");
    expect(r.ok).toBe(true);
    expect(estado.enviados).toHaveLength(1);
  });

  it("texto e áudio: a vez vence depois do texto; o áudio não sai, o texto fica registrado e a resposta conta como entregue", async () => {
    montar({ ai_voice_enabled: true, ai_voice_mode: "audio_plus_text" });
    const noPrazo = vi.fn(async (modo?: ModoDoPrazo) => modo === "agir");
    const r = await sofiaBarberReply("loja-1", "conv-1", "m-1", noPrazo);
    expect(noPrazo.mock.calls).toEqual([["agir"], ["confirmar"]]);
    expect(estado.enviados).toHaveLength(1);
    expect(estado.audios).toBe(0);
    // ok: o worker completa a linha; o próximo claim não manda o texto de novo
    expect(r.ok).toBe(true);
    expect(respostasDaSofia()).toHaveLength(1);
    expect(respostasDaSofia()[0]!.media_type).toBeNull();
  });

  it("texto e áudio no prazo, com a vez viva: os dois saem e a vez é conferida antes do áudio", async () => {
    montar({ ai_voice_enabled: true, ai_voice_mode: "audio_plus_text" });
    const noPrazo = vi.fn(async () => true);
    const r = await sofiaBarberReply("loja-1", "conv-1", "m-1", noPrazo);
    expect(noPrazo.mock.calls).toEqual([["agir"], ["confirmar"]]);
    expect(estado.enviados).toHaveLength(1);
    expect(estado.audios).toBe(1);
    expect(r.ok).toBe(true);
  });
});

describe("ação feita: a linha da fila guarda a ação e o texto da confirmação (R50, opção B)", () => {
  const texto = "Pronto, cancelado: Atendimento, sexta-feira, 02/01/2099 às 10:00.";

  it("registra a ação logo depois de cancelar e guarda o texto ANTES de enviar", async () => {
    estado.cancelarAntes = true;
    montar();
    const enviadosNaHora: number[] = [];
    const registrar = vi.fn(async (_confirmacao?: string) => {
      enviadosNaHora.push(estado.enviados.length);
      return true;
    });
    const noPrazo = vi.fn(async () => true);
    const r = await sofiaBarberReply("loja-1", "conv-1", "m-1", noPrazo, registrar);
    expect(r.ok).toBe(true);
    expect(registrar.mock.calls).toEqual([[], [texto]]);
    expect(enviadosNaHora).toEqual([0, 0]);
    expect(estado.enviados).toEqual([texto]);
  });

  it("a confirmação de uma ação feita fica registrada com o id fixo do item da fila", async () => {
    // teste de quebra: sem o id fixo, a nova tentativa achava a confirmação
    // pelo texto (e um texto igual a dava por enviada sem enviar)
    estado.cancelarAntes = true;
    montar();
    const r = await sofiaBarberReply(
      "loja-1",
      "conv-1",
      "m-1",
      vi.fn(async () => true),
      vi.fn(async () => true),
      "id-fixo-da-confirmacao",
    );
    expect(r.ok).toBe(true);
    expect(respostasDaSofia()).toEqual([
      expect.objectContaining({ id: "id-fixo-da-confirmacao", body: texto, status: "sent" }),
    ]);
  });

  it("resposta sem ação na agenda também fica com o id fixo do item (a reserva a reconhece)", async () => {
    const r = await sofiaBarberReply(
      "loja-1",
      "conv-1",
      "m-1",
      vi.fn(async () => true),
      vi.fn(async () => true),
      "id-fixo-da-confirmacao",
    );
    expect(r.ok).toBe(true);
    expect(respostasDaSofia()).toEqual([
      expect.objectContaining({ id: "id-fixo-da-confirmacao", status: "sent" }),
    ]);
  });

  it("sem ação na agenda, nada é registrado (a idade vale como antes)", async () => {
    const registrar = vi.fn(async () => true);
    const r = await sofiaBarberReply(
      "loja-1",
      "conv-1",
      "m-1",
      vi.fn(async () => true),
      registrar,
    );
    expect(r.ok).toBe(true);
    expect(registrar).not.toHaveBeenCalled();
  });

  it("o texto não foi guardado porque a vez é de outro worker: a confirmação não sai", async () => {
    estado.cancelarAntes = true;
    montar();
    const registrar = vi.fn(async (confirmacao?: string) => confirmacao === undefined);
    const r = await sofiaBarberReply(
      "loja-1",
      "conv-1",
      "m-1",
      vi.fn(async () => true),
      registrar,
    );
    expect(r).toMatchObject({ ok: false, skipped: PULO_FORA_DO_PRAZO });
    expect(estado.enviados).toEqual([]);
  });

  it("o registro que falha (banco fora) não impede a confirmação agora", async () => {
    estado.cancelarAntes = true;
    montar();
    const registrar = vi.fn(async () => {
      throw new Error("caiu");
    });
    const r = await sofiaBarberReply(
      "loja-1",
      "conv-1",
      "m-1",
      vi.fn(async () => true),
      registrar,
    );
    expect(r.ok).toBe(true);
    expect(registrar).toHaveBeenCalledTimes(2);
    expect(estado.enviados).toEqual([texto]);
  });
});

describe("texto e áudio: a voz que falha depois do texto não repete a resposta (R50)", () => {
  it("o texto saiu e o áudio falhou: a resposta conta como entregue (sem nova tentativa)", async () => {
    montar({ ai_voice_mode: "audio_plus_text", ai_voice_enabled: true });
    const evolution = await import("@/lib/atendimento/evolution.server");
    vi.mocked(evolution.sendAudioForShop).mockResolvedValueOnce({ sent: false, skipped: "erro" });
    const r = await sofiaBarberReply(
      "loja-1",
      "conv-1",
      "m-1",
      vi.fn(async () => true),
    );
    expect(r.ok).toBe(true);
    expect(estado.enviados).toEqual(["Tenho horário amanhã às 10h."]);
    expect(respostasDaSofia()).toHaveLength(1);
    expect(respostasDaSofia()[0]).toMatchObject({ media_type: null });
  });

  it("sem o texto (só voz) e o áudio falhou: falha, para a fila tentar de novo", async () => {
    montar({ ai_voice_mode: "audio_only", ai_voice_enabled: true });
    const evolution = await import("@/lib/atendimento/evolution.server");
    vi.mocked(evolution.sendAudioForShop).mockResolvedValueOnce({ sent: false, skipped: "erro" });
    const r = await sofiaBarberReply(
      "loja-1",
      "conv-1",
      "m-1",
      vi.fn(async () => true),
    );
    expect(r.ok).toBe(false);
    expect(respostasDaSofia()).toEqual([]);
  });
});

describe("reserva do envio por item: a mesma resposta não sai duas vezes (R50)", () => {
  const chamar = (reservar: () => Promise<string>, registrar = vi.fn(async () => true)) =>
    sofiaBarberReply(
      "loja-1",
      "conv-1",
      "m-1",
      vi.fn(async () => true),
      registrar,
      "id-fixo",
      reservar as never,
    );

  it("reservado: a resposta sai, com uma reserva (e a reconferência antes do POST), depois do prazo conferido", async () => {
    const ordem: string[] = [];
    const reservar = vi.fn(async () => {
      ordem.push(`reserva com ${estado.enviados.length} enviados`);
      return "reservado";
    });
    const r = await chamar(reservar);
    expect(r.ok).toBe(true);
    // a reserva e a reconferência logo antes do POST, as duas antes de enviar
    expect(reservar).toHaveBeenCalledTimes(2);
    expect(ordem).toEqual(["reserva com 0 enviados", "reserva com 0 enviados"]);
    expect(estado.enviados).toEqual(["Tenho horário amanhã às 10h."]);
  });

  it.each([
    ["ja_enviado", "envio_ja_registrado"],
    ["em_andamento", "envio_em_andamento"],
    ["revisao", "envio_a_revisar"],
    ["sem_vez", PULO_FORA_DO_PRAZO],
  ])("reserva %s: nada sai e nada é gravado", async (reserva, pulo) => {
    // teste de quebra: sem a reserva, a segunda tentativa mandava a resposta de novo
    const r = await chamar(vi.fn(async () => reserva));
    expect(r).toMatchObject({ ok: false, skipped: pulo });
    expect(estado.enviados).toEqual([]);
    expect(estado.audios).toBe(0);
    expect(respostasDaSofia()).toEqual([]);
  });

  it("a confirmação de uma ação feita também passa pela reserva (negada: não sai)", async () => {
    estado.cancelarAntes = true;
    montar();
    const reservar = vi.fn(async () => "em_andamento");
    const r = await chamar(reservar);
    expect(r).toMatchObject({ ok: false, skipped: "envio_em_andamento" });
    expect(reservar).toHaveBeenCalledTimes(1);
    expect(estado.enviados).toEqual([]);
  });

  it("texto e áudio: uma reserva só para a resposta inteira (mais a reconferência antes de cada POST)", async () => {
    montar({ ai_voice_mode: "audio_plus_text", ai_voice_enabled: true });
    const reservar = vi.fn(async () => "reservado");
    const r = await chamar(reservar);
    expect(r.ok).toBe(true);
    expect(reservar).toHaveBeenCalledTimes(3);
    expect(estado.enviados).toHaveLength(1);
    expect(estado.audios).toBe(1);
  });

  it("só voz e a reserva negada: o áudio também não sai", async () => {
    montar({ ai_voice_mode: "audio_only", ai_voice_enabled: true });
    const r = await chamar(vi.fn(async () => "revisao"));
    expect(r).toMatchObject({ ok: false, skipped: "envio_a_revisar" });
    expect(estado.audios).toBe(0);
  });

  it("a reserva que falha (erro no banco) derruba a tentativa sem enviar", async () => {
    await expect(
      chamar(
        vi.fn(async () => {
          throw new Error("banco fora");
        }),
      ),
    ).rejects.toThrow("banco fora");
    expect(estado.enviados).toEqual([]);
  });
});

describe("reconferência da reserva logo antes do POST (R50)", () => {
  const chamar = (reservar: () => Promise<string>) =>
    sofiaBarberReply(
      "loja-1",
      "conv-1",
      "m-1",
      vi.fn(async () => true),
      vi.fn(async () => true),
      "id-fixo",
      reservar as never,
    );
  const emSequencia = (...respostas: string[]) => {
    const fila = [...respostas];
    return vi.fn(async () => fila.shift() ?? "reservado");
  };

  it("a reserva se perdeu antes do POST do texto (outra tentativa mandou para revisão): nada sai e nada é gravado", async () => {
    // teste de quebra do achado do Codex: uma espera longa antes do POST deixava
    // sair a resposta que outra tentativa já tinha mandado para a equipe
    const r = await chamar(emSequencia("reservado", "revisao"));
    expect(r).toMatchObject({ ok: false, skipped: "envio_a_revisar" });
    expect(estado.enviados).toEqual([]);
    expect(respostasDaSofia()).toEqual([]);
  });

  it("só voz: a reserva perdida antes do POST do áudio não deixa o áudio sair", async () => {
    montar({ ai_voice_mode: "audio_only", ai_voice_enabled: true });
    const r = await chamar(emSequencia("reservado", "sem_vez"));
    expect(r).toMatchObject({ ok: false, skipped: PULO_FORA_DO_PRAZO });
    expect(estado.audios).toBe(0);
    expect(respostasDaSofia()).toEqual([]);
  });

  it("texto e voz: o texto saiu e a reserva se perdeu antes do áudio: a resposta conta como entregue", async () => {
    montar({ ai_voice_mode: "audio_plus_text", ai_voice_enabled: true });
    const r = await chamar(emSequencia("reservado", "reservado", "revisao"));
    expect(r.ok).toBe(true);
    expect(estado.enviados).toHaveLength(1);
    expect(estado.audios).toBe(0);
  });
});

describe("resposta que saiu sem ficar no Atendimento vai à equipe (R50 lote 3)", () => {
  it.each([
    ["a resposta final", false],
    ["a confirmação de uma ação feita", true],
  ])("%s: a gravação falha, a conversa vai à equipe e nada sai de novo", async (_nome, acao) => {
    // teste de quebra: antes o item só completava, com log e saúde, e a equipe
    // não via a resposta que o cliente recebeu
    estado.cancelarAntes = acao;
    montar({}, { "whatsapp_messages.insert": { message: "banco fora", code: "57P01" } });
    const erro = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await sofiaBarberReply(
      "loja-1",
      "conv-1",
      "m-1",
      vi.fn(async () => true),
    );
    erro.mockRestore();
    expect(r.ok).toBe(true);
    expect(estado.enviados).toHaveLength(1);
    expect(estado.sb!.tabelas.whatsapp_conversations![0]).toMatchObject({
      human_requested: true,
      aviso_para_equipe: AVISO_RESPOSTA_SEM_REGISTRO,
      priority: "alto",
    });
    expect(estado.sb!.tabelas.integration_logs).toEqual([
      expect.objectContaining({ event: "mensagem_enviada_sem_registro" }),
    ]);
  });

  it("resposta gravada normalmente: a conversa não vai à equipe", async () => {
    const r = await sofiaBarberReply(
      "loja-1",
      "conv-1",
      "m-1",
      vi.fn(async () => true),
    );
    expect(r.ok).toBe(true);
    expect(estado.sb!.tabelas.whatsapp_conversations![0]).toMatchObject({
      human_requested: false,
    });
    expect(estado.sb!.tabelas.whatsapp_conversations![0]).not.toHaveProperty("aviso_para_equipe");
  });
});
