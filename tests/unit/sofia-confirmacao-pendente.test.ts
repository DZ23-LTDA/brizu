/**
 * R50 (opção B): a confirmação de uma ação na agenda já feita no prazo cujo
 * envio falhou. A nova tentativa só reenvia o texto guardado na linha, no modo
 * "confirmar"; sem texto guardado, a conversa vai para a equipe.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  enviados: [] as Array<{ loja: string; para: string; texto: string }>,
  envio: { sent: true, externalId: "ext-9" } as {
    sent: boolean;
    skipped?: string;
    externalId?: string;
  },
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/atendimento/evolution.server", () => ({
  // como o envio de verdade: a reconferência da reserva roda logo antes do POST
  sendTextForShop: vi.fn(
    async (
      loja: string,
      para: string,
      texto: string,
      opcoes?: { antesDoPost?: () => Promise<string | null> },
    ) => {
      const pulo = opcoes?.antesDoPost ? await opcoes.antesDoPost() : null;
      if (pulo) return { sent: false, skipped: pulo };
      estado.enviados.push({ loja, para, texto });
      return estado.envio;
    },
  ),
}));

import {
  AVISO_RESPOSTA_SEM_REGISTRO,
  idDaConfirmacao,
  levarConversaAEquipe,
  registrarMensagemDaSofia,
} from "@/lib/sofia/sofia-registro-do-envio.server";
import {
  AVISO_CONFIRMACAO_NAO_ENVIADA,
  avisarEquipeSemRegistro,
  reenviarConfirmacaoPendente,
} from "@/lib/sofia/sofia-confirmacao-pendente.server";

const acaoEm = "2026-12-18T10:00:00.000Z";
const item = {
  id: "fila-1",
  shop_id: "loja-1",
  conversation_id: "conv-1",
  acao_feita_em: acaoEm,
};
const texto = "Pronto! Seu corte ficou para amanhã às 10h.";

function montar(erros?: Record<string, { message: string; code?: string }>) {
  estado.sb = makeSupabaseMock(
    {
      whatsapp_conversations: [
        {
          id: "conv-1",
          shop_id: "loja-1",
          phone: "5511988887777",
          last_message_preview: "oi",
          priority: "normal",
        },
      ],
      whatsapp_messages: [],
      integration_logs: [],
    },
    { gravar: true, erros },
  );
}

const respostas = () =>
  estado.sb!.tabelas.whatsapp_messages!.filter((m) => m.direction === "outbound");

beforeEach(() => {
  estado.enviados.length = 0;
  estado.envio = { sent: true, externalId: "ext-9" };
  montar();
});

describe("reenvio da confirmação guardada", () => {
  it("reenvia o texto guardado, confere só a vez (modo confirmar) e registra no Atendimento", async () => {
    const noPrazo = vi.fn(async () => true);
    const paraEquipe = vi.fn(async () => true);
    const r = await reenviarConfirmacaoPendente(
      { data: {}, confirmacao_pendente: texto },
      item,
      noPrazo,
      paraEquipe,
    );
    expect(r).toEqual({ mode: "accepted", statusCode: 200 });
    expect(noPrazo.mock.calls).toEqual([["confirmar"]]);
    expect(estado.enviados).toEqual([{ loja: "loja-1", para: "5511988887777", texto }]);
    expect(respostas()).toHaveLength(1);
    expect(respostas()[0]).toMatchObject({ body: texto, status: "sent", external_id: "ext-9" });
    expect(paraEquipe).not.toHaveBeenCalled();
  });

  it("sem texto guardado: não envia nada e manda a conversa para a equipe", async () => {
    const noPrazo = vi.fn(async () => true);
    const paraEquipe = vi.fn(async () => true);
    const r = await reenviarConfirmacaoPendente({ data: {} }, item, noPrazo, paraEquipe);
    expect(r).toEqual({ mode: "expired" });
    expect(paraEquipe).toHaveBeenCalledTimes(1);
    expect(noPrazo).not.toHaveBeenCalled();
    expect(estado.enviados).toEqual([]);
  });

  it("texto em branco conta como sem texto", async () => {
    const paraEquipe = vi.fn(async () => true);
    await reenviarConfirmacaoPendente(
      { confirmacao_pendente: "   " },
      item,
      vi.fn(async () => true),
      paraEquipe,
    );
    expect(paraEquipe).toHaveBeenCalledTimes(1);
    expect(estado.enviados).toEqual([]);
  });

  it("a vez é de outro worker: não reenvia (ele confirma)", async () => {
    const r = await reenviarConfirmacaoPendente(
      { confirmacao_pendente: texto },
      item,
      vi.fn(async () => false),
      vi.fn(async () => true),
    );
    expect(r).toEqual({ mode: "expired" });
    expect(estado.enviados).toEqual([]);
  });

  it("o reenvio que falha volta para a fila (nova tentativa até o teto) sem gravar mensagem", async () => {
    estado.envio = { sent: false, skipped: "instance_disconnected" };
    const r = await reenviarConfirmacaoPendente(
      { confirmacao_pendente: texto },
      item,
      vi.fn(async () => true),
      vi.fn(async () => true),
    );
    expect(r).toEqual({
      mode: "failed",
      code: "SOFIA_CONFIRMACAO_REENVIO_FALHOU:instance_disconnected",
    });
    expect(respostas()).toEqual([]);
  });

  it("conversa de outra loja ou apagada: falha sem enviar", async () => {
    const r = await reenviarConfirmacaoPendente(
      { confirmacao_pendente: texto },
      { ...item, shop_id: "loja-2" },
      vi.fn(async () => true),
      vi.fn(async () => true),
    );
    expect(r).toEqual({ mode: "failed", code: "SOFIA_CONFIRMACAO_SEM_CONVERSA" });
    expect(estado.enviados).toEqual([]);
  });

  it("a confirmação já saiu numa tentativa anterior: não manda de novo", async () => {
    estado.sb!.tabelas.whatsapp_messages!.push({
      id: idDaConfirmacao("fila-1"),
      conversation_id: "conv-1",
      shop_id: "loja-1",
      direction: "outbound",
      status: "sent",
      body: texto,
      sent_by: null,
      created_at: "2026-12-18T10:01:00.000Z",
    });
    const r = await reenviarConfirmacaoPendente(
      { confirmacao_pendente: texto },
      item,
      vi.fn(async () => true),
      vi.fn(async () => true),
    );
    expect(r).toEqual({ mode: "accepted", statusCode: 208 });
    expect(estado.enviados).toEqual([]);
    expect(respostas()).toHaveLength(1);
  });

  it("o mesmo texto da Sofia depois da ação, mas de outra mensagem, não conta como esta confirmação", async () => {
    // teste de quebra: antes a busca era pelo texto e devolvia 208 sem enviar
    estado.sb!.tabelas.whatsapp_messages!.push({
      id: "m-outra-resposta",
      conversation_id: "conv-1",
      shop_id: "loja-1",
      direction: "outbound",
      status: "sent",
      body: texto,
      sent_by: null,
      created_at: "2026-12-18T10:01:00.000Z",
    });
    const r = await reenviarConfirmacaoPendente(
      { confirmacao_pendente: texto },
      item,
      vi.fn(async () => true),
      vi.fn(async () => true),
    );
    expect(r).toEqual({ mode: "accepted", statusCode: 200 });
    expect(estado.enviados).toHaveLength(1);
    const nova = respostas().find((m) => m.id === idDaConfirmacao("fila-1"));
    expect(nova).toMatchObject({ body: texto, status: "sent", sent_by: null });
  });

  it("o id fixo de outra linha da fila não conta como esta confirmação", async () => {
    estado.sb!.tabelas.whatsapp_messages!.push({
      id: idDaConfirmacao("fila-2"),
      conversation_id: "conv-1",
      shop_id: "loja-1",
      direction: "outbound",
      status: "sent",
      body: texto,
      sent_by: null,
      created_at: "2026-12-18T10:01:00.000Z",
    });
    const r = await reenviarConfirmacaoPendente(
      { confirmacao_pendente: texto },
      item,
      vi.fn(async () => true),
      vi.fn(async () => true),
    );
    expect(r).toEqual({ mode: "accepted", statusCode: 200 });
    expect(estado.enviados).toHaveLength(1);
  });

  it("o mesmo texto mandado pela equipe não conta como a confirmação da Sofia", async () => {
    estado.sb!.tabelas.whatsapp_messages!.push({
      id: "m-equipe",
      conversation_id: "conv-1",
      shop_id: "loja-1",
      direction: "outbound",
      status: "sent",
      body: texto,
      sent_by: "atendente-1",
      created_at: "2026-12-18T10:02:00.000Z",
    });
    const r = await reenviarConfirmacaoPendente(
      { confirmacao_pendente: texto },
      item,
      vi.fn(async () => true),
      vi.fn(async () => true),
    );
    expect(r).toEqual({ mode: "accepted", statusCode: 200 });
    expect(estado.enviados).toHaveLength(1);
  });

  it("o mesmo texto enviado ANTES da ação não conta como confirmação", async () => {
    estado.sb!.tabelas.whatsapp_messages!.push({
      id: "m-velha",
      conversation_id: "conv-1",
      shop_id: "loja-1",
      direction: "outbound",
      status: "sent",
      body: texto,
      created_at: "2026-12-18T09:00:00.000Z",
    });
    const r = await reenviarConfirmacaoPendente(
      { confirmacao_pendente: texto },
      item,
      vi.fn(async () => true),
      vi.fn(async () => true),
    );
    expect(r).toEqual({ mode: "accepted", statusCode: 200 });
    expect(estado.enviados).toHaveLength(1);
  });
});

describe("equipe avisada quando o registro da ação falhou", () => {
  it("marca a conversa da loja com o pedido de atendente e o aviso", async () => {
    expect(await avisarEquipeSemRegistro(item)).toBe(true);
    const conversa = estado.sb!.tabelas.whatsapp_conversations![0]!;
    expect(conversa).toMatchObject({
      human_requested: true,
      aviso_para_equipe: AVISO_CONFIRMACAO_NAO_ENVIADA,
      priority: "alto",
    });
    expect(typeof conversa.aviso_para_equipe_em).toBe("string");
  });

  it("conversa crítica continua crítica", async () => {
    estado.sb!.tabelas.whatsapp_conversations![0]!.priority = "critico";
    expect(await avisarEquipeSemRegistro(item)).toBe(true);
    expect(estado.sb!.tabelas.whatsapp_conversations![0]).toMatchObject({
      human_requested: true,
      priority: "critico",
    });
  });

  it("conversa de outra loja: não marca nada e devolve false", async () => {
    expect(await avisarEquipeSemRegistro({ ...item, shop_id: "loja-2" })).toBe(false);
    expect(estado.sb!.tabelas.whatsapp_conversations![0]).not.toHaveProperty("aviso_para_equipe");
  });
});

describe("registro do reenvio que falha depois do envio", () => {
  it("não finge que gravou, não reenvia e deixa o evento que a saúde conta", async () => {
    // teste de quebra: antes o erro do insert era ignorado em silêncio
    montar({ "whatsapp_messages.insert": { message: "banco fora", code: "57P01" } });
    const erro = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await reenviarConfirmacaoPendente(
      { confirmacao_pendente: texto },
      item,
      vi.fn(async () => true),
      vi.fn(async () => true),
    );
    // o cliente já recebeu: a linha não volta para a fila (nada de reenvio)
    expect(r).toEqual({ mode: "accepted", statusCode: 200 });
    expect(estado.enviados).toHaveLength(1);
    expect(respostas()).toEqual([]);
    expect(estado.sb!.tabelas.integration_logs).toEqual([
      expect.objectContaining({
        shop_id: "loja-1",
        provider: "sofia",
        event: "mensagem_enviada_sem_registro",
        status: "error",
        error: "57P01",
      }),
    ]);
    // R50 lote 3: o cliente recebeu e a equipe não vê: a conversa vai à equipe
    expect(estado.sb!.tabelas.whatsapp_conversations![0]).toMatchObject({
      human_requested: true,
      aviso_para_equipe: AVISO_RESPOSTA_SEM_REGISTRO,
      priority: "alto",
    });
    // o log útil leva a conversa e o código, nunca o texto da mensagem
    const linhas = erro.mock.calls.map((c) => c.join(" ")).join("\n");
    expect(linhas).toMatch(/sem registro/);
    expect(linhas).toMatch(/conv-1/);
    expect(linhas).not.toContain(texto);
    erro.mockRestore();
  });

  it("o id fixo já gravado por outra tentativa não conta como falha", async () => {
    montar({ "whatsapp_messages.insert": { message: "duplicate key", code: "23505" } });
    estado.sb!.tabelas.whatsapp_messages!.push({
      id: idDaConfirmacao("fila-1"),
      conversation_id: "conv-1",
      shop_id: "loja-1",
      direction: "outbound",
      status: "sent",
      body: texto,
      sent_by: null,
    });
    // a busca de "já saiu" acharia a linha: aqui ela entra só depois da busca
    // (corrida entre duas tentativas), então o teste vai direto ao registro
    const ok = await registrarMensagemDaSofia(estado.sb as never, {
      id: idDaConfirmacao("fila-1"),
      conversation_id: "conv-1",
      shop_id: "loja-1",
      body: texto,
      status: "sent",
      external_id: "ext-9",
    });
    expect(ok).toBe(true);
    expect(estado.sb!.tabelas.integration_logs).toEqual([]);
    expect(estado.sb!.tabelas.whatsapp_conversations![0]).not.toHaveProperty("human_requested");
  });

  it("conflito de outra chave única (external_id repetido) é falha de registro, não confirmação gravada", async () => {
    // teste de quebra: antes todo 23505 com id fixo era aceito em silêncio
    montar({ "whatsapp_messages.insert": { message: "duplicate key", code: "23505" } });
    const erro = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await reenviarConfirmacaoPendente(
      { confirmacao_pendente: texto },
      item,
      vi.fn(async () => true),
      vi.fn(async () => true),
    );
    expect(r).toEqual({ mode: "accepted", statusCode: 200 });
    expect(estado.enviados).toHaveLength(1);
    expect(estado.sb!.tabelas.integration_logs).toEqual([
      expect.objectContaining({ event: "mensagem_enviada_sem_registro", error: "23505" }),
    ]);
    erro.mockRestore();
  });
});

describe("reserva do envio no reenvio da confirmação (R50)", () => {
  const reenviar = (reservar: () => Promise<string>) =>
    reenviarConfirmacaoPendente(
      { confirmacao_pendente: texto },
      item,
      vi.fn(async () => true),
      vi.fn(async () => true),
      reservar as never,
    );

  it("reservado: reenvia uma vez e grava com o id fixo", async () => {
    const reservar = vi.fn(async () => "reservado");
    await expect(reenviar(reservar)).resolves.toEqual({ mode: "accepted", statusCode: 200 });
    // a reserva e a reconferência logo antes do POST
    expect(reservar).toHaveBeenCalledTimes(2);
    expect(estado.enviados).toHaveLength(1);
    expect(respostas()).toEqual([
      expect.objectContaining({ id: idDaConfirmacao("fila-1"), status: "sent" }),
    ]);
  });

  it("já gravada (outra tentativa registrou): não reenvia e completa (208)", async () => {
    await expect(reenviar(vi.fn(async () => "ja_enviado"))).resolves.toEqual({
      mode: "accepted",
      statusCode: 208,
    });
    expect(estado.enviados).toEqual([]);
  });

  it("em andamento em outra tentativa: não reenvia, volta à fila", async () => {
    // teste de quebra: sem a reserva, a vez vencida no meio do envio fazia a
    // segunda tentativa mandar a mesma confirmação
    await expect(reenviar(vi.fn(async () => "em_andamento"))).resolves.toEqual({
      mode: "failed",
      code: "SOFIA_ENVIO_EM_ANDAMENTO",
    });
    expect(estado.enviados).toEqual([]);
  });

  it.each(["revisao", "sem_vez"])(
    "reserva %s: não reenvia e a linha não é completada",
    async (r) => {
      await expect(reenviar(vi.fn(async () => r))).resolves.toEqual({ mode: "expired" });
      expect(estado.enviados).toEqual([]);
      expect(respostas()).toEqual([]);
    },
  );
});

describe("reconferência da reserva logo antes do POST no reenvio (R50)", () => {
  const reenviar = (...respostas: string[]) => {
    const fila = [...respostas];
    return reenviarConfirmacaoPendente(
      { confirmacao_pendente: texto },
      item,
      vi.fn(async () => true),
      vi.fn(async () => true),
      vi.fn(async () => fila.shift() ?? "reservado") as never,
    );
  };

  it.each([
    ["revisao", { mode: "expired" }],
    ["sem_vez", { mode: "expired" }],
    ["em_andamento", { mode: "failed", code: "SOFIA_ENVIO_EM_ANDAMENTO" }],
    ["ja_enviado", { mode: "accepted", statusCode: 208 }],
  ])("a reserva virou %s antes do POST: não reenvia e nada é gravado", async (r, esperado) => {
    // teste de quebra: sem a reconferência, a espera antes do POST deixava sair
    // a confirmação que outra tentativa já mandou para a equipe conferir
    await expect(reenviar("reservado", r)).resolves.toEqual(esperado);
    expect(estado.enviados).toEqual([]);
    expect(respostas()).toEqual([]);
  });
});

describe("resposta sem registro e a equipe (R50 lote 3)", () => {
  const mensagem = {
    conversation_id: "conv-1",
    shop_id: "loja-1",
    body: texto,
    external_id: "ext-1",
  };

  it("envio que falhou e não gravou: nada vai à equipe (não houve resposta ao cliente)", async () => {
    montar({ "whatsapp_messages.insert": { message: "banco fora", code: "57P01" } });
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => {});
    const ok = await registrarMensagemDaSofia(estado.sb as never, {
      ...mensagem,
      status: "failed",
    });
    aviso.mockRestore();
    expect(ok).toBe(false);
    expect(estado.sb!.tabelas.whatsapp_conversations![0]).not.toHaveProperty("human_requested");
  });

  it("a conversa crítica não é rebaixada para alta", async () => {
    montar({ "whatsapp_messages.insert": { message: "banco fora", code: "57P01" } });
    estado.sb!.tabelas.whatsapp_conversations![0]!.priority = "critico";
    const erro = vi.spyOn(console, "error").mockImplementation(() => {});
    await registrarMensagemDaSofia(estado.sb as never, { ...mensagem, status: "sent" });
    erro.mockRestore();
    expect(estado.sb!.tabelas.whatsapp_conversations![0]).toMatchObject({
      human_requested: true,
      priority: "critico",
    });
  });

  it("um aviso ainda vigente não é apagado: o novo é somado a ele", async () => {
    // teste de quebra do achado do Codex: antes o aviso novo substituía a
    // confirmação não enviada, e a equipe deixava de ver a ação a avisar
    montar({ "whatsapp_messages.insert": { message: "banco fora", code: "57P01" } });
    const agora = new Date().toISOString();
    Object.assign(estado.sb!.tabelas.whatsapp_conversations![0]!, {
      human_requested: true,
      human_requested_at: agora,
      aviso_para_equipe: AVISO_CONFIRMACAO_NAO_ENVIADA,
      aviso_para_equipe_em: agora,
    });
    const erro = vi.spyOn(console, "error").mockImplementation(() => {});
    await registrarMensagemDaSofia(estado.sb as never, { ...mensagem, status: "sent" });
    await registrarMensagemDaSofia(estado.sb as never, { ...mensagem, status: "sent" });
    erro.mockRestore();
    // os dois avisos, e o mesmo aviso não se repete numa segunda falha
    expect(estado.sb!.tabelas.whatsapp_conversations![0]!.aviso_para_equipe).toBe(
      `${AVISO_CONFIRMACAO_NAO_ENVIADA} ${AVISO_RESPOSTA_SEM_REGISTRO}`,
    );
  });

  it("dois avisos ao mesmo tempo na mesma conversa: os dois ficam (a gravação confere o aviso lido)", async () => {
    // teste de quebra do achado do Codex/DeepSeek: com leitura e gravação
    // soltas, as duas leituras viam o mesmo aviso e a última gravação apagava a outra
    montar();
    const agora = new Date().toISOString();
    Object.assign(estado.sb!.tabelas.whatsapp_conversations![0]!, {
      human_requested: true,
      human_requested_at: agora,
      aviso_para_equipe: "Aviso A.",
      aviso_para_equipe_em: agora,
    });
    const conversa = { conversation_id: "conv-1", shop_id: "loja-1" };
    const [b, c] = await Promise.all([
      levarConversaAEquipe(estado.sb as never, conversa, "Aviso B."),
      levarConversaAEquipe(estado.sb as never, conversa, "Aviso C."),
    ]);
    expect([b, c]).toEqual([true, true]);
    const final = String(estado.sb!.tabelas.whatsapp_conversations![0]!.aviso_para_equipe);
    expect(final).toContain("Aviso A.");
    expect(final).toContain("Aviso B.");
    expect(final).toContain("Aviso C.");
  });

  it("um aviso vencido (pedido de atendente já encerrado) é trocado pelo novo", async () => {
    montar({ "whatsapp_messages.insert": { message: "banco fora", code: "57P01" } });
    Object.assign(estado.sb!.tabelas.whatsapp_conversations![0]!, {
      human_requested: false,
      human_requested_at: "2026-12-01T10:00:00.000Z",
      aviso_para_equipe: AVISO_CONFIRMACAO_NAO_ENVIADA,
      aviso_para_equipe_em: "2026-12-01T10:00:00.000Z",
    });
    const erro = vi.spyOn(console, "error").mockImplementation(() => {});
    await registrarMensagemDaSofia(estado.sb as never, { ...mensagem, status: "sent" });
    erro.mockRestore();
    expect(estado.sb!.tabelas.whatsapp_conversations![0]).toMatchObject({
      human_requested: true,
      aviso_para_equipe: AVISO_RESPOSTA_SEM_REGISTRO,
    });
  });

  it("se nem a equipe puder ser avisada, fica no log e nada é lançado", async () => {
    montar({
      "whatsapp_messages.insert": { message: "banco fora", code: "57P01" },
      "whatsapp_conversations.update": { message: "banco fora", code: "57P01" },
    });
    const erro = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      registrarMensagemDaSofia(estado.sb as never, { ...mensagem, status: "sent" }),
    ).resolves.toBe(false);
    const linhas = erro.mock.calls.map((c) => c.join(" ")).join("\n");
    erro.mockRestore();
    expect(linhas).toMatch(/equipe não foi avisada/);
    expect(linhas).toMatch(/conv-1/);
    expect(linhas).not.toContain(texto);
  });
});
