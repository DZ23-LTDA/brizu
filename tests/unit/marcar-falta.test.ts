import { describe, expect, it, vi } from "vitest";

const toastMock = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }));
vi.mock("sonner", () => ({ toast: toastMock }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

import {
  avisarRegistroDaFaltaFalhou,
  marcarFalta,
  mensagemDaFaltaRegistrada,
} from "@/lib/marcar-falta";
import { valorDaFalta } from "@/lib/revenue-protection.functions";

describe("marcarFalta (mesmo caminho na Agenda e no Hoje)", () => {
  it("grava o status e registra a falta mandando SÓ o id (nenhum valor sai da tela)", async () => {
    const gravarStatus = vi.fn().mockResolvedValue({ ok: true });
    const registrarFalta = vi.fn().mockResolvedValue({ ok: true });
    const r = await marcarFalta({ gravarStatus, registrarFalta }, "loja-a", "ag-1");
    expect(r).toEqual({ tipo: "ok" });
    expect(gravarStatus).toHaveBeenCalledWith({
      data: { shopId: "loja-a", appointmentId: "ag-1", status: "no_show" },
    });
    expect(registrarFalta).toHaveBeenCalledWith({ data: { appointmentId: "ag-1" } });
    // nada de valor, percentual nem prévia no que vai ao servidor da cobrança
    expect(Object.keys(registrarFalta.mock.calls[0]![0].data)).toEqual(["appointmentId"]);
  });

  it("status recusado (já encerrado) não registra a falta", async () => {
    const registrarFalta = vi.fn();
    const r = await marcarFalta(
      {
        gravarStatus: vi.fn().mockResolvedValue({ ok: false, code: "INVALID_STATE" }),
        registrarFalta,
      },
      "loja-a",
      "ag-1",
    );
    expect(r).toEqual({ tipo: "status_recusado", code: "INVALID_STATE" });
    expect(registrarFalta).not.toHaveBeenCalled();
  });

  it("registro que falha não some: devolve registro_falhou", async () => {
    const r = await marcarFalta(
      {
        gravarStatus: vi.fn().mockResolvedValue({ ok: true }),
        registrarFalta: vi.fn().mockRejectedValue(new Error("rede")),
      },
      "loja-a",
      "ag-1",
    );
    expect(r).toEqual({ tipo: "registro_falhou" });
  });

  it("gravar status que LANÇA (rede) não some calado: devolve status_falhou e não registra", async () => {
    const registrarFalta = vi.fn();
    const r = await marcarFalta(
      { gravarStatus: vi.fn().mockRejectedValue(new Error("rede")), registrarFalta },
      "loja-a",
      "ag-1",
    );
    expect(r).toEqual({ tipo: "status_falhou" });
    expect(registrarFalta).not.toHaveBeenCalled();
  });

  it("registro que RESPONDE { ok: false } (sem lançar) também é registro_falhou", async () => {
    const r = await marcarFalta(
      {
        gravarStatus: vi.fn().mockResolvedValue({ ok: true }),
        registrarFalta: vi.fn().mockResolvedValue({ ok: false, code: "QUALQUER" }),
      },
      "loja-a",
      "ag-1",
    );
    expect(r).toEqual({ tipo: "registro_falhou" });
  });

  it("devolve o valor que o SERVIDOR gravou (a prévia pode ter ficado velha)", async () => {
    const r = await marcarFalta(
      {
        gravarStatus: vi.fn().mockResolvedValue({ ok: true }),
        registrarFalta: vi.fn().mockResolvedValue({ ok: true, chargeAmount: 37.5 }),
      },
      "loja-a",
      "ag-1",
    );
    expect(r).toEqual({ tipo: "ok", valorGravado: 37.5 });
    expect(mensagemDaFaltaRegistrada(37.5)).toMatch(/37,50/);
    expect(mensagemDaFaltaRegistrada(0)).toBe("Falta marcada e registrada, sem cobrança.");
    expect(mensagemDaFaltaRegistrada(undefined)).toBe("Falta marcada e registrada para cobrança.");
  });

  it("falta já registrada antes mostra o valor que ESTÁ gravado (retry, duplo clique)", async () => {
    const r = await marcarFalta(
      {
        gravarStatus: vi.fn().mockResolvedValue({ ok: true }),
        registrarFalta: vi
          .fn()
          .mockResolvedValue({ ok: true, chargeAmount: 25, alreadyRegistered: true }),
      },
      "loja-a",
      "ag-1",
    );
    expect(r).toEqual({ tipo: "ok", valorGravado: 25 });
  });

  it("recusa permanente (não está mais em falta) é registro_recusado, sem retry", async () => {
    const r = await marcarFalta(
      {
        gravarStatus: vi.fn().mockResolvedValue({ ok: true }),
        registrarFalta: vi.fn().mockResolvedValue({ ok: false, code: "NAO_ESTA_EM_FALTA" }),
      },
      "loja-a",
      "ag-1",
    );
    expect(r).toEqual({ tipo: "registro_recusado" });
  });

  it("'Registrar de novo' que recebe recusa permanente troca o aviso infinito por um que fecha", async () => {
    toastMock.error.mockClear();
    toastMock.info.mockClear();
    const registrarFalta = vi.fn().mockResolvedValue({ ok: false, code: "NAO_ESTA_EM_FALTA" });
    const depois = vi.fn();
    avisarRegistroDaFaltaFalhou({ registrarFalta }, "ag-9", depois);
    const [, opcoes] = toastMock.error.mock.calls[0]!;
    opcoes.action.onClick();
    await vi.waitFor(() => expect(toastMock.info).toHaveBeenCalled());
    const [, infoOpcoes] = toastMock.info.mock.calls[0]!;
    expect(infoOpcoes.id).toBe("falta-sem-registro-ag-9");
    expect(infoOpcoes.duration).not.toBe(Number.POSITIVE_INFINITY);
    expect(toastMock.error).toHaveBeenCalledTimes(1);
    expect(depois).toHaveBeenCalled();
  });

  it("o aviso de registro falho fica na tela e 'Registrar de novo' tenta de novo", async () => {
    toastMock.error.mockClear();
    const registrarFalta = vi.fn().mockResolvedValue({ ok: true });
    const depois = vi.fn();
    avisarRegistroDaFaltaFalhou({ registrarFalta }, "ag-1", depois);
    const [titulo, opcoes] = toastMock.error.mock.calls[0]!;
    expect(titulo).toMatch(/registro para cobrança falhou/);
    expect(opcoes.duration).toBe(Number.POSITIVE_INFINITY);
    expect(opcoes.action.label).toBe("Registrar de novo");
    opcoes.action.onClick();
    await vi.waitFor(() =>
      expect(registrarFalta).toHaveBeenCalledWith({ data: { appointmentId: "ag-1" } }),
    );
    await vi.waitFor(() => expect(toastMock.success).toHaveBeenCalled());
    expect(depois).toHaveBeenCalled();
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
