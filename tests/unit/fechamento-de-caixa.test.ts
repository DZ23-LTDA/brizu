import { describe, expect, it } from "vitest";

import { lerRespostaDoFechamento } from "@/lib/financeiro/fechamento-de-caixa";

// Leitura única da resposta de dz23_close_cash_session (PLANO-BRIZU 2.3f e 2.3i),
// usada pelo Financeiro e por /admin/caixa.
describe("lerRespostaDoFechamento", () => {
  it("ok com os dois valores: fechado com os valores do banco", () => {
    expect(
      lerRespostaDoFechamento([{ ok: true, expected_cents: 12000, difference_cents: -500 }]),
    ).toEqual({ tipo: "fechado", expectedCents: 12000, differenceCents: -500 });
    // objeto solto (sem array) também
    expect(lerRespostaDoFechamento({ ok: true, expected_cents: 0, difference_cents: 0 })).toEqual({
      tipo: "fechado",
      expectedCents: 0,
      differenceCents: 0,
    });
  });

  it.each([
    [{ ok: true, expected_cents: 100 }],
    [{ ok: true, difference_cents: 0 }],
    [{ ok: true, expected_cents: null, difference_cents: 0 }],
    [{ ok: true }],
  ])("ok sem algum valor (%j): fechado sem valores, nunca zero inventado", (linha) => {
    expect(lerRespostaDoFechamento([linha])).toEqual({ tipo: "fechado_sem_valores" });
  });

  it.each([
    ["session_already_closed", "Este caixa já tinha sido fechado."],
    ["notes_too_long", "As observações passam de 500 caracteres."],
    ["session_not_found", "Caixa não encontrado."],
    ["outro", "Não foi possível fechar o caixa."],
  ])("recusa %s: mensagem em português", (motivo, mensagem) => {
    expect(lerRespostaDoFechamento([{ ok: false, reason: motivo }])).toEqual({
      tipo: "recusado",
      motivo,
      mensagem,
    });
  });

  it.each(["constructor", "toString", "__proto__", "hasOwnProperty"])(
    "motivo %j (nome herdado de objeto): mensagem genérica, nunca uma função",
    (motivo) => {
      const r = lerRespostaDoFechamento([{ ok: false, reason: motivo }]);
      expect(r).toEqual({ tipo: "recusado", motivo, mensagem: "Não foi possível fechar o caixa." });
    },
  );

  it("resposta vazia ou nula: recusada (não afirma fechamento)", () => {
    expect(lerRespostaDoFechamento(null).tipo).toBe("recusado");
    expect(lerRespostaDoFechamento([]).tipo).toBe("recusado");
  });
});
