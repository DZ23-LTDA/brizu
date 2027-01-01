/**
 * A porta das gravações do /agendar no e2e da D8
 * (tests/e2e/support/consulta-da-disponibilidade.ts): só o corpo da consulta da
 * disponibilidade, com a loja pedida, passa; qualquer outra forma é gravação. Os
 * corpos são os que o cliente do TanStack Start manda (seroval), escritos à mão.
 */
import { describe, expect, it } from "vitest";
import {
  criarPortaoDaDisponibilidade,
  ehConsultaDaDisponibilidade,
} from "../e2e/support/consulta-da-disponibilidade";

const LOJA = "e5c00000-0000-4000-8000-0000000000a0";

/** O corpo serializado de uma chamada com a entrada dada (chaves e valores seroval). */
function corpo(
  entrada: Array<[string, unknown]>,
  { envelope = ["data", "context"], contexto = { t: 2, s: 1 } as unknown } = {},
) {
  return JSON.stringify({
    t: {
      t: 10,
      i: 0,
      p: {
        k: envelope,
        v: [
          { t: 10, i: 1, p: { k: entrada.map(([k]) => k), v: entrada.map(([, v]) => v) }, o: 0 },
          ...(envelope.length > 1 ? [contexto] : []),
        ],
      },
      o: 0,
    },
    f: 127,
    m: [],
  });
}

const DISPONIBILIDADE: Array<[string, unknown]> = [
  ["shopId", { t: 1, s: LOJA }],
  ["dateISO", { t: 1, s: "2026-12-23" }],
  ["professionalId", { t: 2, s: 0 }],
  ["serviceId", { t: 1, s: "e5c00000-0000-4000-8000-0000000000c1" }],
  ["durationMinutes", { t: 0, s: 30 }],
];

describe("e2e: a consulta da disponibilidade é a única função liberada no /agendar", () => {
  it("libera a consulta da disponibilidade da loja pedida (com e sem contexto)", () => {
    expect(ehConsultaDaDisponibilidade(corpo(DISPONIBILIDADE), LOJA)).toBe(true);
    expect(ehConsultaDaDisponibilidade(corpo(DISPONIBILIDADE, { envelope: ["data"] }), LOJA)).toBe(
      true,
    );
  });

  it.each([
    ["chave a mais na entrada", corpo([...DISPONIBILIDADE, ["clientName", { t: 1, s: "x" }]])],
    ["sem shopId", corpo(DISPONIBILIDADE.filter(([k]) => k !== "shopId"))],
    ["sem dateISO", corpo(DISPONIBILIDADE.filter(([k]) => k !== "dateISO"))],
    [
      "outra loja",
      corpo([
        ["shopId", { t: 1, s: "00000000-0000-4000-8000-000000000000" }],
        ...DISPONIBILIDADE.slice(1),
      ]),
    ],
    [
      "contexto com objeto (terceiro objeto)",
      corpo(DISPONIBILIDADE, { contexto: { t: 10, i: 2, p: { k: ["x"], v: [{ t: 1, s: "y" }] } } }),
    ],
    ["envelope sem data", corpo(DISPONIBILIDADE, { envelope: ["context", "data"] })],
    ["JSON inválido", "{não é json"],
    ["corpo vazio", ""],
    [
      "JSON comum com as mesmas chaves",
      JSON.stringify({ data: { shopId: LOJA, dateISO: "2026-12-23" } }),
    ],
  ])("trata como gravação: %s", (_rotulo, texto) => {
    expect(ehConsultaDaDisponibilidade(texto, LOJA)).toBe(false);
  });
});

describe("e2e da D8: o portão fixa o endereço da função de disponibilidade", () => {
  const VALIDO = corpo(DISPONIBILIDADE);
  const ENDERECO = "/_serverFn/3f9a1c";

  it("deixa passar a disponibilidade, sempre pelo mesmo endereço", () => {
    const portao = criarPortaoDaDisponibilidade(LOJA);
    expect(portao(ENDERECO, VALIDO)).toBe(true);
    expect(portao(ENDERECO, VALIDO)).toBe(true);
  });

  it("outro endereço de função com corpo válido é gravação", () => {
    const portao = criarPortaoDaDisponibilidade(LOJA);
    expect(portao(ENDERECO, VALIDO)).toBe(true);
    expect(portao("/_serverFn/7b2e44", VALIDO)).toBe(false);
  });

  it("corpo fora do contrato não fixa o endereço nem passa", () => {
    const portao = criarPortaoDaDisponibilidade(LOJA);
    expect(portao("/_serverFn/7b2e44", "{}")).toBe(false);
    expect(portao(ENDERECO, VALIDO)).toBe(true);
    expect(portao("/_serverFn/7b2e44", VALIDO)).toBe(false);
  });

  it("fora de /_serverFn/ nunca passa", () => {
    expect(criarPortaoDaDisponibilidade(LOJA)("/api/public/booking", VALIDO)).toBe(false);
  });
});
