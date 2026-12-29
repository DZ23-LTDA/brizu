import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { textoDoHistorico } from "@/lib/agenda/historico-texto";
import {
  avisoDaTroca,
  mensagemDaTrocaDeServico,
  recusaDoValorNovo,
} from "@/lib/agenda/troca-de-servico";

const FUSO = "America/Sao_Paulo";
const GENERICA = "Não foi possível trocar o serviço.";
const recusa = (code: string, resto = {}) =>
  mensagemDaTrocaDeServico({ ok: false, code, ...resto }, FUSO).replace(/\s/g, " ");

describe("frases da troca de serviço", () => {
  it("todo código que a rotina do banco responde tem frase própria", () => {
    const sql = readFileSync("supabase/migrations/20261124003549_brizu_trocar_servico.sql", "utf8");
    const codigos = new Set(
      [...sql.matchAll(/'([A-Z]+(?:_[A-Z]+)+)'/g)]
        .map((m) => m[1]!)
        .filter(
          // perguntas (a tela abre um diálogo) e o que a tela nunca manda
          (c) =>
            ![
              "VALOR_DIFERENTE",
              "FORA_DO_EXPEDIENTE",
              "CONFLITO_GOOGLE",
              "DADOS_INVALIDOS",
            ].includes(c),
        ),
    );
    expect(codigos.size).toBeGreaterThan(15);
    for (const c of codigos) expect(recusa(c, { minutos: 90 }), c).not.toBe(GENERICA);
    expect(recusa("OUTRO")).toBe(GENERICA);
  });

  it("o horário que não cabe diz quanto o serviço novo leva", () => {
    expect(recusa("HORARIO_OCUPADO", { minutos: 90 })).toBe(
      "O serviço novo leva 90 minutos e não cabe antes do próximo horário.",
    );
  });

  it("valor novo menor que o pago é recusado; igual ou maior, não", () => {
    const troca = {
      valor_atual: 80,
      atual_a_confirmar: false,
      valor_novo: 40,
      tipo_novo: "fixo",
      muda_valor: true,
      minutos_atual: 30,
      minutos_novo: 30,
      muda_minutos: false,
      pago: 40,
    };
    expect(recusaDoValorNovo(troca)).toBeNull();
    expect(recusaDoValorNovo({ ...troca, pago: 40.01 })).toMatch(/mais do que o serviço novo/);
    expect(
      recusaDoValorNovo({ ...troca, valor_novo: 0, tipo_novo: "a_combinar", pago: 20 }),
    ).toMatch(/ainda não tem valor definido/);
  });

  it("depois de trocar: o clube, o que falta e o que conferir", () => {
    expect(avisoDaTroca({ ok: true, idempotente: false, coberto: true, pago: 0 }, "Corte")).toEqual(
      {
        titulo: "Serviço trocado para Corte, incluído no clube.",
        detalhe: undefined,
      },
    );
    expect(
      avisoDaTroca({ ok: true, idempotente: false, pago: 40, falta: 0 }, "Barba").detalhe,
    ).toMatch(/^Já pagos: R\$\s40,00\. Não falta receber nada\.$/);
    expect(
      avisoDaTroca({ ok: true, idempotente: false, conferir_clube: true }, "Corte").detalhe,
    ).toBe("Há outro serviço nesta comanda. Confira se o clube foi aplicado.");
  });

  it("o histórico conta de qual serviço para qual", () => {
    expect(
      textoDoHistorico(
        {
          criado_em: "2026-12-29T17:32:00Z",
          evento: "servico",
          de: "confirmed",
          para: "confirmed",
          quem: "Ana",
          origem: "equipe",
          motivo: "Corte para Barba; valor trocado de R$ 80,00 para R$ 40,00",
        },
        FUSO,
        "2026-12-29",
      ),
    ).toBe(
      "Serviço trocado por Ana, 14:32 — Corte para Barba; valor trocado de R$ 80,00 para R$ 40,00",
    );
  });
});
