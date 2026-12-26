import { describe, expect, it } from "vitest";

import { readFileSync } from "node:fs";

import { avisoParaEquipe, rotuloDoAviso } from "@/lib/atendimento/aviso-para-equipe";
import { AVISO_CONFIRMACAO_NAO_ENVIADA } from "@/lib/sofia/sofia-confirmacao-pendente.server";
import { AVISO_RESPOSTA_SEM_REGISTRO } from "@/lib/sofia/sofia-registro-do-envio.server";

const aviso = "Confirmação não enviada: avise o cliente.";

describe("aviso para a equipe (R50)", () => {
  it("vale com o pedido de atendente aberto que ele trouxe (carimbado logo depois)", () => {
    expect(
      avisoParaEquipe({
        human_requested: true,
        human_requested_at: "2026-12-18T10:00:00.050Z",
        aviso_para_equipe: aviso,
        aviso_para_equipe_em: "2026-12-18T10:00:00.000Z",
      }),
    ).toBe(aviso);
  });

  it("vale com um pedido que já estava aberto antes", () => {
    expect(
      avisoParaEquipe({
        human_requested: true,
        human_requested_at: "2026-12-18T09:00:00.000Z",
        aviso_para_equipe: aviso,
        aviso_para_equipe_em: "2026-12-18T10:00:00.000Z",
      }),
    ).toBe(aviso);
  });

  it("some com o pedido encerrado", () => {
    expect(
      avisoParaEquipe({
        human_requested: false,
        human_requested_at: "2026-12-18T10:00:00.000Z",
        aviso_para_equipe: aviso,
        aviso_para_equipe_em: "2026-12-18T10:00:00.000Z",
      }),
    ).toBeNull();
  });

  it("um pedido novo por outro motivo, depois, não mostra o aviso velho", () => {
    expect(
      avisoParaEquipe({
        human_requested: true,
        human_requested_at: "2026-12-19T08:00:00.000Z",
        aviso_para_equipe: aviso,
        aviso_para_equipe_em: "2026-12-18T10:00:00.000Z",
      }),
    ).toBeNull();
  });

  it("sem aviso, ou só com espaços, nada aparece", () => {
    expect(
      avisoParaEquipe({ human_requested: true, human_requested_at: null, aviso_para_equipe: null }),
    ).toBeNull();
    expect(
      avisoParaEquipe({
        human_requested: true,
        human_requested_at: null,
        aviso_para_equipe: "  ",
        aviso_para_equipe_em: "2026-12-18T10:00:00.000Z",
      }),
    ).toBeNull();
  });
});

describe("rótulo do aviso na lista de conversas (R50 lote 3)", () => {
  // o aviso que o gatilho da revisão grava (20261124002970)
  const revisao =
    "Resposta a conferir: a Sofia pode ter respondido ao cliente sem registrar a mensagem. Confira com o cliente se ele recebeu a resposta.";

  it("o gatilho da revisão grava exatamente este texto", () => {
    const migracao = readFileSync(
      "supabase/migrations/20261124002970_brizu_reserva_do_envio_da_sofia.sql",
      "utf8",
    ).replace(/'\s*\n\s*\|\|\s*'/g, "");
    expect(migracao).toContain(revisao);
  });

  it.each([
    [AVISO_CONFIRMACAO_NAO_ENVIADA, "Confirmação não enviada"],
    [AVISO_RESPOSTA_SEM_REGISTRO, "Resposta sem registro"],
    [revisao, "Resposta a conferir"],
  ])("cada aviso mostra o seu título, não sempre o da confirmação (%#)", (texto, rotulo) => {
    // teste de quebra do achado do Codex: a lista mostrava "Confirmação não
    // enviada" também para a resposta sem registro
    expect(rotuloDoAviso(texto)).toBe(rotulo);
  });

  it("avisos somados: um rótulo que diz que são mais de um", () => {
    expect(rotuloDoAviso(`${AVISO_CONFIRMACAO_NAO_ENVIADA} ${AVISO_RESPOSTA_SEM_REGISTRO}`)).toBe(
      "Avisos para a equipe",
    );
  });

  it("aviso sem título: rótulo genérico", () => {
    expect(rotuloDoAviso("Ligue para o cliente.")).toBe("Aviso para a equipe");
  });

  it("a lista usa o rótulo do aviso, não um texto fixo", () => {
    const lista = readFileSync("src/components/admin/atendimento/ConversationList.tsx", "utf8");
    expect(lista).toContain('{rotuloDoAviso(avisoParaEquipe(conv) ?? "")}');
    expect(lista).not.toMatch(/>\s*Confirmação não enviada\s*</);
  });
});
