import { describe, expect, it } from "vitest";

import { acoesDaSituacao } from "@/lib/agenda/acoes-da-situacao";

const CHEGADA = "2026-12-21T14:00:00Z";

describe("tabela única das ações por situação", () => {
  it.each([
    [
      "pending",
      null,
      "confirmar",
      ["remarcar", "trocar-servico", "qr"],
      ["chegou", "faltou", "cancelar"],
    ],
    [
      "confirmed",
      null,
      "chegou",
      ["remarcar", "trocar-servico", "qr", "comanda"],
      ["concluir", "faltou", "cancelar"],
    ],
    [
      "pending",
      CHEGADA,
      "concluir",
      ["comanda", "trocar-servico", "desfazer-chegada"],
      ["cancelar"],
    ],
    [
      "confirmed",
      CHEGADA,
      "concluir",
      ["comanda", "trocar-servico", "desfazer-chegada"],
      ["cancelar"],
    ],
    ["completed", null, null, ["comanda"], []],
    ["canceled", null, null, [], []],
    ["no_show", null, null, ["desfazer-falta"], []],
  ] as const)("%s (chegada: %s)", (status, chegada, principal, secundarias, menu) => {
    const r = acoesDaSituacao({ status, checked_in_at: chegada });
    expect(r.principal).toBe(principal);
    expect(r.secundarias).toEqual(secundarias);
    expect(r.menu).toEqual(menu);
  });

  it("cliente que já chegou não vira falta (o banco recusa) e encerrado não muda: Concluído só cobra, Cancelado nem isso", () => {
    expect(acoesDaSituacao({ status: "confirmed", checked_in_at: CHEGADA }).menu).not.toContain(
      "faltou",
    );
    for (const [status, resta] of [
      ["completed", ["comanda"]],
      ["canceled", []],
    ] as const) {
      const r = acoesDaSituacao({ status });
      expect([r.principal, ...r.secundarias, ...r.menu].filter(Boolean)).toEqual(resta);
    }
  });

  it("no máximo uma ação principal, e ela nunca se repete nas demais", () => {
    for (const status of ["pending", "confirmed", "completed", "canceled", "no_show"]) {
      for (const checked_in_at of [null, CHEGADA]) {
        const r = acoesDaSituacao({ status, checked_in_at });
        if (r.principal) {
          expect(r.secundarias).not.toContain(r.principal);
          expect(r.menu).not.toContain(r.principal);
        }
        expect(new Set([...r.secundarias, ...r.menu]).size).toBe(
          r.secundarias.length + r.menu.length,
        );
      }
    }
  });

  it("status desconhecido cai em Pendente, como o resto da interface", () => {
    expect(acoesDaSituacao({ status: "qualquer" }).principal).toBe("confirmar");
  });
});
