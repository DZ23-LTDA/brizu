import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  camposTrocaveis,
  ENTRADA_DA_ETAPA,
  planoDaTroca,
  rotuloDoEnvio,
  textoDoPasso,
} from "@/components/booking-wizard/passos";
import type { Step } from "@/components/booking-wizard/types";

describe("Passo X de 4 do /agendar", () => {
  it("conta 4 passos; data e horário juntos, os dados no último", () => {
    const textos = ([1, 2, 3, 4, 6] as Step[]).map((s) => textoDoPasso(s));
    expect(textos).toEqual([1, 2, 3, 3, 4].map((n) => `Passo ${n} de 4`));
  });

  it("a etapa de dados (antes de enviar) nunca se diz confirmada", () => {
    expect(textoDoPasso(6)).not.toMatch(/confirmad/i);
  });

  it("nunca mostra um passo maior que o total", () => {
    for (const s of [1, 2, 3, 4, 6] as Step[]) {
      const m = /Passo (\d) de (\d)/.exec(textoDoPasso(s));
      if (m) expect(Number(m[1])).toBeLessThanOrEqual(Number(m[2]));
    }
  });
});

describe("sem a etapa do profissional", () => {
  it("conta três passos, sem pular número", () => {
    const textos = ([1, 3, 4, 6] as Step[]).map((s) => textoDoPasso(s, true));
    expect(textos).toEqual(["Passo 1 de 3", "Passo 2 de 3", "Passo 2 de 3", "Passo 3 de 3"]);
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
    expect(rota).toContain("textoDoPasso(step, step > 1 && etapaDoProfissionalPulada)");
    expect(rota).not.toMatch(/Etapa \{|etapaVisivel|Etapa \d+ de 5/);
    const modulo = readFileSync("src/components/booking-wizard/passos.ts", "utf8");
    const importacoes = [...modulo.matchAll(/^import .* from "(.*)";$/gm)].map((m) => m[1]);
    expect(importacoes).toEqual(["./types"]);
  });
});

describe("Trocar do resumo", () => {
  const base = { temData: true, temHorario: true, quantosProfissionais: 2 };
  it("só oferece o que já ficou para trás", () => {
    expect(camposTrocaveis({ ...base, step: 1 })).toEqual([]);
    expect(camposTrocaveis({ ...base, step: 2 })).toEqual(["servico"]);
    expect(camposTrocaveis({ ...base, step: 3 })).toEqual(["servico", "profissional"]);
    expect(camposTrocaveis({ ...base, step: 6 })).toEqual([
      "servico",
      "profissional",
      "data",
      "horario",
    ]);
  });
  it("com um profissional só não há o que trocar", () => {
    expect(camposTrocaveis({ ...base, step: 6, quantosProfissionais: 1 })).not.toContain(
      "profissional",
    );
  });
  it("leva à etapa certa e desfaz só o necessário", () => {
    const sem = { semPreferencia: false };
    expect(planoDaTroca("servico", sem).etapa).toBe(1);
    expect(planoDaTroca("profissional", sem).etapa).toBe(2);
    expect(planoDaTroca("data", sem)).toEqual({
      etapa: 3,
      limparData: true,
      limparProfissional: false,
    });
    expect(planoDaTroca("horario", sem).limparData).toBe(false);
  });
  it("trocar o horário com 'sem preferência' libera o profissional de novo", () => {
    expect(planoDaTroca("horario", { semPreferencia: true }).limparProfissional).toBe(true);
    expect(planoDaTroca("horario", { semPreferencia: false }).limparProfissional).toBe(false);
  });
});

describe("transição das etapas (só CSS)", () => {
  it("todas as classes são motion-safe: quem pede menos movimento não vê animação", () => {
    for (const classe of ENTRADA_DA_ETAPA.split(" ")) expect(classe).toMatch(/^motion-safe:/);
  });

  it("não começa invisível (o horário já aparece enquanto entra)", () => {
    expect(ENTRADA_DA_ETAPA).toContain("motion-safe:fade-in-60");
    expect(ENTRADA_DA_ETAPA).not.toMatch(/fade-in(-0)?( |$)/);
  });

  it("as etapas seguintes entram; a lista de serviços (vinda do servidor) não", () => {
    const passos = readFileSync("src/components/booking-wizard/BookingWizardSteps.tsx", "utf8");
    expect(passos.match(/\$\{ENTRADA_DA_ETAPA\}/g)).toHaveLength(3);
    const servico = passos.slice(
      passos.indexOf("export function StepService"),
      passos.indexOf("export function StepProfessional"),
    );
    expect(servico).not.toContain("ENTRADA_DA_ETAPA");
    expect(readFileSync("src/components/booking-wizard/StepClientInfo.tsx", "utf8")).toContain(
      "${ENTRADA_DA_ETAPA}",
    );
  });
});

describe("loja que pede o profissional primeiro (F27-6)", () => {
  it("o Trocar leva ao passo certo", () => {
    const opcoes = { semPreferencia: false, profissionalPrimeiro: true };
    expect(planoDaTroca("profissional", opcoes).etapa).toBe(1);
    expect(planoDaTroca("servico", opcoes).etapa).toBe(2);
    expect(planoDaTroca("data", opcoes).etapa).toBe(3);
  });

  it("só oferece trocar o que já ficou para trás, na ordem nova", () => {
    const base = { temData: false, temHorario: false, quantosProfissionais: 2 };
    expect(camposTrocaveis({ ...base, step: 2, profissionalPrimeiro: true })).toEqual([
      "profissional",
    ]);
    expect(camposTrocaveis({ ...base, step: 3, profissionalPrimeiro: true })).toEqual([
      "servico",
      "profissional",
    ]);
  });
});
