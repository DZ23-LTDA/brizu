/**
 * Botão "Confirmar envio" da Sofia (migração 20261124001930): o servidor só
 * envia depois de consumir o nonce no banco (uso único), e envia o conteúdo
 * GRAVADO, com a chave sofia-confirmacao:<nonce>. Qualquer recusa do banco, erro
 * ou conteúdo que não confere: nada sai.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const st = vi.hoisted(() => ({
  rpc: vi.fn(),
  sendText: vi.fn(),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { rpc: st.rpc },
}));
vi.mock("@/lib/atendimento/whatsapp-hub.server", () => ({ sendText: st.sendText }));

import { OutboxDeliveryUncertainError } from "@/lib/realtime/delivery-uncertain.server";
import {
  cancelarEnvioSofia,
  confirmarEnvioSofia,
  emitirConfirmacaoEnvio,
  hashConteudoEnvio,
} from "@/lib/sofia/sofia-envio-whatsapp.server";

const ctx = {
  shopId: "11111111-1111-4111-8111-111111111111",
  userId: "22222222-2222-4222-8222-222222222222",
  threadId: "33333333-3333-4333-8333-333333333333",
};
const NONCE = "44444444-4444-4444-8444-444444444444";
const gravado = { destino: "5511900000000", texto: "Seu horário está confirmado!" };
const consumoOk = () => ({
  data: [
    {
      ok: true,
      motivo: null,
      destino: gravado.destino,
      texto: gravado.texto,
      conteudo_hash: hashConteudoEnvio(gravado.destino, gravado.texto),
    },
  ],
  error: null,
});

beforeEach(() => {
  vi.clearAllMocks();
  st.sendText.mockResolvedValue({ id: "wamid.1", status: "sent" });
});

describe("confirmar envio (botão)", () => {
  it("consumo ok: envia o conteúdo GRAVADO, com a chave do nonce", async () => {
    st.rpc.mockResolvedValue(consumoOk());
    await expect(confirmarEnvioSofia(ctx, NONCE)).resolves.toEqual({
      status: "sent",
      id: "wamid.1",
    });
    expect(st.rpc).toHaveBeenCalledWith("brizu_sofia_consumir_confirmacao_envio", {
      _nonce: NONCE,
      _shop_id: ctx.shopId,
      _user_id: ctx.userId,
      _thread_id: ctx.threadId,
    });
    expect(st.sendText).toHaveBeenCalledOnce();
    expect(st.sendText).toHaveBeenCalledWith({
      to: gravado.destino,
      text: gravado.texto,
      shopId: ctx.shopId,
      externalId: `sofia-confirmacao:${NONCE}`,
      deliveryRetries: 0,
      finalidade: { tipo: "operacional" },
    });
  });

  it("nonce em maiúsculas: a chave do hub usa a forma canônica (minúscula)", async () => {
    st.rpc.mockResolvedValue(consumoOk());
    await confirmarEnvioSofia(ctx, NONCE.toUpperCase());
    expect(st.rpc.mock.calls[0][1]).toMatchObject({ _nonce: NONCE });
    expect(st.sendText.mock.calls[0][0]).toMatchObject({
      externalId: `sofia-confirmacao:${NONCE}`,
    });
  });

  it.each(["ja_usada", "vencida", "nao_encontrada", "sem_permissao", "conteudo_alterado"])(
    "banco recusa (%s): nada sai",
    async (motivo) => {
      st.rpc.mockResolvedValue({
        data: [{ ok: false, motivo, destino: null, texto: null, conteudo_hash: null }],
        error: null,
      });
      await expect(confirmarEnvioSofia(ctx, NONCE)).resolves.toEqual({
        status: "not_sent",
        motivo,
      });
      expect(st.sendText).not.toHaveBeenCalled();
    },
  );

  it("erro do banco no consumo: falha fechada, nada sai", async () => {
    st.rpc.mockResolvedValue({ data: null, error: { message: "rede" } });
    await expect(confirmarEnvioSofia(ctx, NONCE)).resolves.toEqual({
      status: "error",
      motivo: "confirmacao_indisponivel",
    });
    expect(st.sendText).not.toHaveBeenCalled();
  });

  it("resposta sem linha: nada sai", async () => {
    st.rpc.mockResolvedValue({ data: [], error: null });
    await expect(confirmarEnvioSofia(ctx, NONCE)).resolves.toMatchObject({ status: "not_sent" });
    expect(st.sendText).not.toHaveBeenCalled();
  });

  it("hash gravado não confere com o conteúdo devolvido: nada sai", async () => {
    const r = consumoOk();
    r.data[0].texto = "Texto trocado";
    st.rpc.mockResolvedValue(r);
    await expect(confirmarEnvioSofia(ctx, NONCE)).resolves.toEqual({
      status: "not_sent",
      motivo: "conteudo_alterado",
    });
    expect(st.sendText).not.toHaveBeenCalled();
  });

  it("nada saiu: o servidor emite uma prévia NOVA do conteúdo gravado (o nonce velho não volta)", async () => {
    const NOVO = "55555555-5555-4555-8555-555555555555";
    st.rpc.mockResolvedValueOnce(consumoOk()).mockResolvedValueOnce({
      data: [
        {
          nonce: NOVO,
          vence_em: "2026-12-03T12:20:00Z",
          destino: gravado.destino,
          conteudo_hash: hashConteudoEnvio(gravado.destino, gravado.texto),
        },
      ],
      error: null,
    });
    st.sendText.mockRejectedValue(new Error("whatsapp_evolution_provider_not_configured"));
    await expect(confirmarEnvioSofia(ctx, NONCE)).resolves.toEqual({
      status: "retry",
      motivo: "whatsapp_evolution_provider_not_configured",
      nonce: NOVO,
      venceEm: "2026-12-03T12:20:00Z",
    });
    expect(st.rpc).toHaveBeenLastCalledWith("brizu_sofia_emitir_confirmacao_envio", {
      _shop_id: ctx.shopId,
      _user_id: ctx.userId,
      _thread_id: ctx.threadId,
      _destino: gravado.destino,
      _texto: gravado.texto,
      _substitui_nonce: NONCE,
    });
    expect(st.rpc.mock.calls.map((c) => c[0])).not.toContain(
      "brizu_sofia_reabrir_confirmacao_envio",
    );
  });

  it("já usada com substituto pendente (recarregou a tela): devolve o nonce novo, nada sai", async () => {
    const NOVO = "55555555-5555-4555-8555-555555555555";
    st.rpc.mockResolvedValue({
      data: [
        {
          ok: false,
          motivo: "ja_usada",
          destino: null,
          texto: null,
          conteudo_hash: null,
          substituto: NOVO,
          substituto_vence_em: "2026-12-03T12:20:00Z",
        },
      ],
      error: null,
    });
    await expect(confirmarEnvioSofia(ctx, NONCE)).resolves.toEqual({
      status: "retry",
      motivo: "substituida",
      nonce: NOVO,
      venceEm: "2026-12-03T12:20:00Z",
    });
    expect(st.sendText).not.toHaveBeenCalled();
  });

  it("desfecho incerto do hub (ex.: Meta sem recibo): erro 'envio_incerto', nunca falso enviado nem prévia nova", async () => {
    st.rpc.mockResolvedValueOnce(consumoOk());
    st.sendText.mockRejectedValue(
      new OutboxDeliveryUncertainError("whatsapp_meta_receipt_missing"),
    );
    await expect(confirmarEnvioSofia(ctx, NONCE)).resolves.toEqual({
      status: "error",
      motivo: "envio_incerto",
    });
    expect(st.rpc).toHaveBeenCalledOnce();
  });

  it("o envio pode estar em voo ou ter saído (o banco recusa a prévia nova): erro", async () => {
    st.rpc.mockResolvedValueOnce(consumoOk()).mockResolvedValueOnce({
      data: null,
      error: { message: "sofia_confirmacao_envio_em_andamento" },
    });
    st.sendText.mockRejectedValue(new Error("whatsapp_envio_em_andamento"));
    await expect(confirmarEnvioSofia(ctx, NONCE)).resolves.toEqual({
      status: "error",
      motivo: "whatsapp_envio_em_andamento",
    });
    expect(st.sendText).toHaveBeenCalledOnce();
  });
});

describe("prévia e cancelar", () => {
  it("emitir devolve o nonce e confere o hash do banco", async () => {
    st.rpc.mockResolvedValue({
      data: [
        {
          nonce: NONCE,
          vence_em: "2026-12-03T12:10:00Z",
          destino: gravado.destino,
          conteudo_hash: hashConteudoEnvio(gravado.destino, gravado.texto),
        },
      ],
      error: null,
    });
    await expect(
      emitirConfirmacaoEnvio(ctx, { to: "+55 11 90000-0000", text: gravado.texto }),
    ).resolves.toEqual({ nonce: NONCE, venceEm: "2026-12-03T12:10:00Z", destino: gravado.destino });
    expect(st.sendText).not.toHaveBeenCalled();
  });

  it("emitir com hash divergente ou erro do banco: lança (sem prévia)", async () => {
    st.rpc.mockResolvedValueOnce({
      data: [
        { nonce: NONCE, vence_em: "x", destino: gravado.destino, conteudo_hash: "0".repeat(64) },
      ],
      error: null,
    });
    await expect(emitirConfirmacaoEnvio(ctx, { to: gravado.destino, text: "Oi" })).rejects.toThrow(
      "sofia_confirmacao_hash_divergente",
    );
    st.rpc.mockResolvedValueOnce({ data: null, error: { message: "sem permissão" } });
    await expect(emitirConfirmacaoEnvio(ctx, { to: gravado.destino, text: "Oi" })).rejects.toThrow(
      "sofia_confirmacao_nao_emitida",
    );
  });

  it("cancelar chama a RPC e nunca envia", async () => {
    st.rpc.mockResolvedValue({ data: true, error: null });
    await expect(cancelarEnvioSofia(ctx, NONCE)).resolves.toBe(true);
    expect(st.rpc).toHaveBeenCalledWith("brizu_sofia_cancelar_confirmacao_envio", {
      _nonce: NONCE,
      _shop_id: ctx.shopId,
      _user_id: ctx.userId,
      _thread_id: ctx.threadId,
    });
    expect(st.sendText).not.toHaveBeenCalled();
  });

  it("o hash é o mesmo do banco (só dígitos do destino + quebra de linha + texto)", () => {
    expect(hashConteudoEnvio("+55 (11) 90000-0000", "Oi")).toBe(
      hashConteudoEnvio("5511900000000", "Oi"),
    );
    expect(hashConteudoEnvio("5511900000000", "Oi")).toMatch(/^[0-9a-f]{64}$/);
  });
});
