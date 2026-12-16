import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { rotuloDoEnvio, textoDoPasso } from "@/components/booking-wizard/passos";
import type { Step } from "@/components/booking-wizard/types";

describe("Passo X de 4 do /agendar", () => {
  it("conta 4 passos; data e horário juntos, resumo e dados no último", () => {
    const textos = ([1, 2, 3, 4, 5, 6] as Step[]).map(textoDoPasso);
    expect(textos).toEqual([1, 2, 3, 3, 4, 4].map((n) => `Passo ${n} de 4`));
  });

  it("a etapa de dados (antes de enviar) nunca se diz confirmada", () => {
    expect(textoDoPasso(6)).not.toMatch(/confirmad/i);
  });

  it("nunca mostra um passo maior que o total", () => {
    for (const s of [1, 2, 3, 4, 5, 6] as Step[]) {
      const m = /Passo (\d) de (\d)/.exec(textoDoPasso(s));
      if (m) expect(Number(m[1])).toBeLessThanOrEqual(Number(m[2]));
    }
  });
});

describe("total no botão de envio", () => {
  it("sem cobrança on-line mostra o preço do serviço", () => {
    expect(
      rotuloDoEnvio({ previsaoConhecida: true, cobrancaOnline: null, precoDoServico: "R$ 45,00" }),
    ).toBe("Finalizar Agendamento · R$ 45,00 no local");
  });

  it("com cobrança on-line mostra o valor cobrado agora", () => {
    expect(
      rotuloDoEnvio({
        previsaoConhecida: true,
        cobrancaOnline: "R$ 20,00",
        precoDoServico: "R$ 45,00",
      }),
    ).toBe("Agendar e pagar · R$ 20,00");
  });

  it("sem a previsão da cobrança (consultando ou falhou) não promete valor", () => {
    expect(
      rotuloDoEnvio({ previsaoConhecida: false, cobrancaOnline: null, precoDoServico: "R$ 45,00" }),
    ).toBe("Finalizar Agendamento");
  });

  it("a rota usa o texto do passo e o módulo não puxa código de pagamento", () => {
    const rota = readFileSync("src/routes/agendar.$shopSlug.tsx", "utf8");
    expect(rota).toContain("textoDoPasso(step)");
    expect(rota).not.toMatch(/Etapa \{|etapaVisivel|Etapa \d+ de 5/);
    const modulo = readFileSync("src/components/booking-wizard/passos.ts", "utf8");
    const importacoes = [...modulo.matchAll(/^import .* from "(.*)";$/gm)].map((m) => m[1]);
    expect(importacoes).toEqual(["./types"]);
  });
});
