import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

import { ehRespostaDeConfirmacao, textoDaPresencaConfirmada } from "@/lib/presenca";
import { textoDoLembrete } from "@/lib/lembrete-texto";

describe("resposta de confirmação", () => {
  it.each(["1", " 1 ", "1.", "1️⃣", "👍", "👍🏽", "👍️", "Sim", "SIM!", "confirmo", "Confirmado."])(
    "%j confirma",
    (texto) => expect(ehRespostaDeConfirmacao(texto)).toBe(true),
  );
  it.each(["", "2", "11", "1 hora", "sim, mas atrasado", "não", "👎", "ok", "1👍", null])(
    "%j segue para a Sofia",
    (texto) => expect(ehRespostaDeConfirmacao(texto)).toBe(false),
  );
});

describe("textos que o banco reconhece", () => {
  const lembrete = textoDoLembrete({
    cliente: "Ana",
    loja: { name: "Dom Pedro" },
    quando: "amanhã",
    dataHora: "18/12 às 13:00",
    temConta: false,
    origem: null,
    pedirConfirmacao: true,
  });
  const migracao = readFileSync(
    "supabase/migrations/20261124002530_brizu_presenca_confirmada.sql",
    "utf8",
  );

  it("o lembrete pede a resposta só para quem não confirmou", () => {
    expect(lembrete.split("\n")).toContain("Responda 1 para confirmar que vai.");
    expect(
      textoDoLembrete({
        cliente: "Ana",
        loja: null,
        quando: "em ~2h",
        dataHora: "x",
        temConta: false,
        origem: null,
        pedirConfirmacao: false,
      }),
    ).not.toContain("Responda 1");
  });

  it("lembrete e resposta começam como a função do banco espera", () => {
    const resposta = textoDaPresencaConfirmada("2099-01-02T16:00:00Z", "America/Sao_Paulo");
    expect(resposta).toBe("Presença confirmada para sex, 02/01 às 13:00, obrigado!");
    // cliente de loja em outro relógio: a hora é a da loja, e a mensagem diz qual
    expect(textoDaPresencaConfirmada("2026-01-02T16:00:00Z", "America/Manaus")).toBe(
      "Presença confirmada para sex, 02/01 às 12:00 (horário de Manaus), obrigado!",
    );
    expect(migracao).toContain("NOT LIKE '%Lembrete: você tem horário%'");
    expect(migracao).toContain("NOT LIKE 'Presença confirmada%'");
    expect(lembrete).toContain("Lembrete: você tem horário");
    expect(resposta.startsWith("Presença confirmada")).toBe(true);
  });
});
