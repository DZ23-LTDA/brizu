import { describe, expect, it, vi } from "vitest";
import {
  confirmarPresenca,
  respostaDaPresenca,
  type FontesDaPresenca,
} from "@/lib/cliente/confirmar-presenca.logica";

/**
 * "Vou comparecer" pela conta. A posse e o estado do horário são decididos pela função
 * do banco (provada em tests/sql/presenca-posse.sql: dono da ficha, quem agendou, equipe,
 * outro cliente, anônimo, passado, cancelado, já confirmado); aqui, o que o servidor faz em
 * volta e a tradução da resposta.
 */
const ID = "11111111-2222-4333-8444-555555555555";
function mundo(resposta = "confirmada", limite = true) {
  return {
    limitar: vi.fn(async () => limite),
    confirmar: vi.fn(async () => resposta),
  } satisfies FontesDaPresenca;
}

describe("tradução da resposta do banco", () => {
  it("confirmada e já confirmada são sucesso; encerrado e não encontrado são recusas", () => {
    expect(respostaDaPresenca("confirmada")).toEqual({ ok: true });
    expect(respostaDaPresenca("ja_confirmada")).toEqual({ ok: true });
    expect(respostaDaPresenca("encerrado")).toEqual({ ok: false, motivo: "encerrado" });
    expect(respostaDaPresenca("somente_leitura")).toEqual({ ok: false, motivo: "somente_leitura" });
    expect(respostaDaPresenca("nao_encontrado")).toEqual({ ok: false, motivo: "nao_encontrado" });
  });

  it("resposta que a versão não conhece é erro, nunca sucesso calado", () => {
    for (const estranha of ["", "ok", "true", "null", "undefined"]) {
      expect(() => respostaDaPresenca(estranha)).toThrow("presenca_resposta_inesperada");
    }
  });
});

describe("confirmar presença pelo servidor", () => {
  it("usuário logado: chama a função do banco com o id e devolve a tradução", async () => {
    const f = mundo("confirmada");
    expect(await confirmarPresenca(ID, "user-1", f)).toEqual({ ok: true });
    expect(f.confirmar).toHaveBeenCalledWith(ID);
    const g = mundo("nao_encontrado");
    expect(await confirmarPresenca(ID, "dona", g)).toEqual({ ok: false, motivo: "nao_encontrado" });
  });

  it("anônimo: recusado antes de qualquer chamada ao banco", async () => {
    for (const anonimo of [null, undefined, ""]) {
      const f = mundo();
      await expect(confirmarPresenca(ID, anonimo, f)).rejects.toThrow("nao_autenticado");
      expect(f.limitar).not.toHaveBeenCalled();
      expect(f.confirmar).not.toHaveBeenCalled();
    }
  });

  it("limite por usuário estourado: recusa sem chamar o banco", async () => {
    const f = mundo("confirmada", false);
    await expect(confirmarPresenca(ID, "user-1", f)).rejects.toThrow("rate_limit_exceeded");
    expect(f.confirmar).not.toHaveBeenCalled();
  });

  it("erro do banco propaga (a tela diz que não deu para confirmar)", async () => {
    const f = mundo();
    f.confirmar.mockRejectedValue(new Error("presenca_confirmar_falhou"));
    await expect(confirmarPresenca(ID, "user-1", f)).rejects.toThrow("presenca_confirmar_falhou");
  });
});
