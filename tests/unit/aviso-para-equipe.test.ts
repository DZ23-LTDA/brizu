import { describe, expect, it } from "vitest";

import { avisoParaEquipe } from "@/components/admin/atendimento/aviso-para-equipe";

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
