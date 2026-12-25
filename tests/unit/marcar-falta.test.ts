import { describe, expect, it, vi } from "vitest";

const toastMock = vi.hoisted(() => ({
  error: vi.fn(),
  success: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: toastMock }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

import { marcarFalta, mensagemDaFaltaRegistrada } from "@/lib/marcar-falta";
import { valorDaFalta } from "@/lib/financeiro/revenue-protection.functions";

describe("marcarFalta (mesmo caminho na Agenda e no Hoje)", () => {
  it("o banco gravou o evento junto com a falta: não chama recordNoShow e mostra o valor gravado", async () => {
    // registrarFalta disponível de propósito: prova que marcarFalta não o usa
    const registrarFalta = vi.fn();
    const passos = {
      gravarStatus: vi
        .fn()
        .mockResolvedValue({ ok: true, falta: { eventId: "evt-1", chargeAmount: 16.67 } }),
      registrarFalta,
    };
    const r = await marcarFalta(passos, "loja-a", "ag-1");
    expect(r).toEqual({ tipo: "ok", valorGravado: 16.67 });
    expect(registrarFalta).not.toHaveBeenCalled();
  });

  it("resposta ok SEM o evento (contrato quebrado): não conclui e não faz 2ª gravação", async () => {
    const gravarStatus = vi.fn().mockResolvedValue({ ok: true });
    const registrarFalta = vi.fn();
    const passos = { gravarStatus, registrarFalta };
    const r = await marcarFalta(passos, "loja-a", "ag-1");
    expect(r).toEqual({ tipo: "sem_confirmacao" });
    expect(gravarStatus).toHaveBeenCalledWith({
      data: { shopId: "loja-a", appointmentId: "ag-1", status: "no_show" },
    });
    expect(registrarFalta).not.toHaveBeenCalled();
  });

  it("nada de valor, percentual nem prévia sai da tela: só loja, id e status", async () => {
    const gravarStatus = vi
      .fn()
      .mockResolvedValue({ ok: true, falta: { eventId: "e", chargeAmount: 0 } });
    await marcarFalta({ gravarStatus }, "loja-a", "ag-1");
    expect(Object.keys(gravarStatus.mock.calls[0]![0].data).sort()).toEqual([
      "appointmentId",
      "shopId",
      "status",
    ]);
  });

  it("sobrou comanda aberta com outros itens: avisa; sem ela, não diz nada", async () => {
    const falta = { eventId: "e", chargeAmount: 0 };
    toastMock.warning.mockReset();
    await marcarFalta(
      { gravarStatus: vi.fn().mockResolvedValue({ ok: true, falta, comandaAberta: false }) },
      "loja-a",
      "ag-1",
    );
    expect(toastMock.warning).not.toHaveBeenCalled();
    await marcarFalta(
      { gravarStatus: vi.fn().mockResolvedValue({ ok: true, falta, comandaAberta: true }) },
      "loja-a",
      "ag-1",
    );
    expect(toastMock.warning).toHaveBeenCalledWith(
      expect.stringMatching(/comanda aberta com outros itens/),
    );
  });

  it("status recusado (já encerrado) não registra a falta", async () => {
    const registrarFalta = vi.fn();
    const passos = {
      gravarStatus: vi.fn().mockResolvedValue({ ok: false, code: "INVALID_STATE" }),
      registrarFalta,
    };
    const r = await marcarFalta(passos, "loja-a", "ag-1");
    expect(r).toEqual({ tipo: "status_recusado", code: "INVALID_STATE" });
    expect(registrarFalta).not.toHaveBeenCalled();
  });

  it("gravar status que LANÇA (rede) não some calado: devolve status_falhou e não registra", async () => {
    const registrarFalta = vi.fn();
    const passos = { gravarStatus: vi.fn().mockRejectedValue(new Error("rede")), registrarFalta };
    const r = await marcarFalta(passos, "loja-a", "ag-1");
    expect(r).toEqual({ tipo: "status_falhou" });
    expect(registrarFalta).not.toHaveBeenCalled();
  });

  it("mensagem com o valor que o BANCO gravou (a prévia pode ter ficado velha)", () => {
    expect(mensagemDaFaltaRegistrada(37.5)).toMatch(/37,50/);
    expect(mensagemDaFaltaRegistrada(0)).toBe("Falta marcada e registrada, sem cobrança.");
    expect(mensagemDaFaltaRegistrada(undefined)).toBe("Falta marcada e registrada para cobrança.");
  });
});

describe("valorDaFalta (a regra única do servidor)", () => {
  it.each([
    [50, { no_show_percent: 50, enabled: true }, { percent: 50, amount: 25 }],
    [80, { no_show_percent: 100, enabled: true }, { percent: 100, amount: 80 }],
    // meio centavo arredonda para cima (antes o toFixed de ponto flutuante dava 16.66)
    [33.33, { no_show_percent: 50, enabled: true }, { percent: 50, amount: 16.67 }],
    [10.05, { no_show_percent: 30, enabled: true }, { percent: 30, amount: 3.02 }],
    ["49.90", { no_show_percent: 100, enabled: true }, { percent: 100, amount: 49.9 }],
    [50, { no_show_percent: 50, enabled: false }, { percent: 0, amount: 0 }],
    [50, null, { percent: 0, amount: 0 }],
    [null, { no_show_percent: 50, enabled: true }, { percent: 50, amount: 0 }],
  ])("preço %p, política %j → %j", (preco, politica, esperado) => {
    expect(valorDaFalta(preco, politica)).toEqual(esperado);
  });
});
