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
  sendTextForShop: vi.fn(async (loja: string, para: string, texto: string) => {
    estado.enviados.push({ loja, para, texto });
    return estado.envio;
  }),
}));

import {
  idDaConfirmacao,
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
