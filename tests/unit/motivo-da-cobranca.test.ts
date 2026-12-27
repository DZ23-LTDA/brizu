import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  COBRANCA_NAO_CONCLUIDA,
  FRASE_DO_MOTIVO,
  STRIPE_FORA_DO_AR,
  STRIPE_RECUSOU_O_PEDIDO,
  motivoDaCobranca,
} from "@/lib/financeiro/motivo-da-cobranca";

describe("motivo da cobrança na tela de proteção", () => {
  it.each([
    "Your card was declined.",
    "No such customer: 'cus_123'",
    'null value in column "x" violates not-null constraint',
    "Maria Souza",
    "",
  ])("%j não é nosso: frase geral, sem repetir o texto", (texto) => {
    expect(motivoDaCobranca(texto)).toBe(COBRANCA_NAO_CONCLUIDA);
  });

  it("texto cru colado a uma marca nossa também não aparece", () => {
    for (const marca of [
      "conferência falhou em 2026-12-25T10:00:00Z",
      "revisão manual da receita",
    ]) {
      const lido = motivoDaCobranca(`${marca}: No such customer: Maria Souza`);
      expect(lido).not.toMatch(/No such|Maria/);
      expect(lido).toMatch(/avise o suporte/i);
    }
  });

  it.each([...Object.values(FRASE_DO_MOTIVO), STRIPE_FORA_DO_AR, STRIPE_RECUSOU_O_PEDIDO])(
    "recusa da Stripe já traduzida segue igual: %s",
    (frase) => {
      expect(motivoDaCobranca(frase)).toBe(frase);
      expect(motivoDaCobranca(`não deu para conferir o cartão: ${frase}`)).toBe(frase);
    },
  );

  it("duas marcas: as duas frases, com os códigos para achar na Stripe", () => {
    expect(
      motivoDaCobranca(
        "receita a lançar no razão (pi_1) | revisão manual: segunda cobrança pi_2 confirmada além de pi_1; estornar a sobra e conferir manualmente",
      ),
    ).toBe(
      "A cobrança entrou. O lançamento no financeiro sai sozinho. Há mais de uma cobrança para esta falta. Devolva na Stripe a que está sobrando. Na Stripe: pi_1, pi_2.",
    );
  });

  it("nada cobrado diz que pode tentar de novo; sem certeza, manda conferir antes", () => {
    expect(
      motivoDaCobranca(
        "conferido na Stripe em 2026-12-25: tentativa recusada (pi_1=canceled); nada cobrado",
      ),
    ).toBe("Nada foi cobrado. Pode tentar cobrar de novo. Na Stripe: pi_1.");
    expect(
      motivoDaCobranca("cobrado na Stripe (status=succeeded); gravação falhou: conferir"),
    ).toMatch(/Confira na Stripe antes de cobrar de novo/);
  });

  // toda marca escrita no código tem frase: marca nova sem frase reprova aqui
  it("nenhuma marca gravada pelo Brizu cai na frase geral", () => {
    const fontes = [
      "src/lib/financeiro/revenue-charges.functions.ts",
      "src/lib/financeiro/cobranca-falta/conferencia.server.ts",
    ].map((f) => readFileSync(f, "utf8"));
    const textos = fontes.flatMap((fonte) => [
      ...[
        ...fonte.matchAll(
          /(?:stripe_error:|naoConfere\(|marcaDaReserva =|const revisao =)[^;`"]{0,90}?([`"])((?:(?!\1)[\s\S])+)\1/g,
        ),
      ].map((m) => m[2]!),
      ...[...fonte.matchAll(/[?:]\s*`((?:conferido|status)[^`]*)`/g)].map((m) => m[1]!),
    ]);
    const marcas = textos
      .map((t) => t.replace(/\$\{(?:[^{}]|\{[^}]*\})*\}/g, "x"))
      .filter((t) =>
        /cobr|confer|receita|status=|cartão|valor zero|agendamento desta falta|reaberta/.test(t),
      )
      // a de texto aninhado tem exemplo próprio, acima
      .filter((t) => !/^[A-ZÀ-Ú]|\$\{atuais/.test(t));
    expect(marcas.length).toBeGreaterThan(20);
    const semFrase = marcas.filter(
      (m) =>
        motivoDaCobranca(m) === COBRANCA_NAO_CONCLUIDA &&
        !m.startsWith("não deu para conferir o cartão: "),
    );
    expect(semFrase).toEqual([]);
  });
});
