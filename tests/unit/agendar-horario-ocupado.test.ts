import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  rascunhoAposHorarioOcupado,
  recomecarContexto,
  voltarPorHorarioOcupado,
  type AcoesDoHorarioOcupado,
} from "@/components/booking-wizard/horario-ocupado";
import type { BookingDraft } from "@/components/booking-wizard/types";

function acoesFalsas() {
  const ordem: string[] = [];
  const marca =
    (nome: string) =>
    (...args: unknown[]) =>
      ordem.push(args.length ? `${nome}:${JSON.stringify(args[0])}` : nome);
  const acoes: AcoesDoHorarioOcupado = {
    guardarDados: vi.fn(marca("guardarDados")),
    devolverHold: vi.fn(marca("devolverHold")),
    limparHold: vi.fn(marca("limparHold")),
    limparProfissional: vi.fn(marca("limparProfissional")),
    limparHorario: vi.fn(marca("limparHorario")),
    ajustarRascunho: vi.fn(marca("ajustarRascunho")),
    ligarAviso: vi.fn(marca("ligarAviso")),
    irParaEtapaDoHorario: vi.fn(marca("irParaEtapaDoHorario")),
  };
  return { acoes, ordem };
}

const dados = { name: "Ana Teste", phone: "(11) 98888-7777" };

describe("F16: voltarPorHorarioOcupado", () => {
  it("guarda os dados, esquece o horário, liga o aviso e volta à etapa do horário", () => {
    const { acoes, ordem } = acoesFalsas();
    voltarPorHorarioOcupado(dados, { holdId: null, semPreferencia: false }, acoes);
    expect(acoes.guardarDados).toHaveBeenCalledWith(dados);
    expect(acoes.limparHorario).toHaveBeenCalledTimes(1);
    expect(acoes.ajustarRascunho).toHaveBeenCalledWith({ semPreferencia: false });
    expect(acoes.ligarAviso).toHaveBeenCalledTimes(1);
    // a etapa muda por último, com o estado já pronto
    expect(ordem.at(-1)).toBe("irParaEtapaDoHorario");
  });

  it("com profissional escolhido, mantém o profissional", () => {
    const { acoes } = acoesFalsas();
    voltarPorHorarioOcupado(dados, { holdId: null, semPreferencia: false }, acoes);
    expect(acoes.limparProfissional).not.toHaveBeenCalled();
  });

  it("com 'sem preferência', volta a mostrar os horários de todos", () => {
    const { acoes } = acoesFalsas();
    voltarPorHorarioOcupado(dados, { holdId: null, semPreferencia: true }, acoes);
    expect(acoes.limparProfissional).toHaveBeenCalledTimes(1);
    expect(acoes.ajustarRascunho).toHaveBeenCalledWith({ semPreferencia: true });
  });

  it("devolve o hold do horário perdido e zera o contador", () => {
    const { acoes } = acoesFalsas();
    voltarPorHorarioOcupado(dados, { holdId: "hold-1", semPreferencia: false }, acoes);
    expect(acoes.devolverHold).toHaveBeenCalledWith("hold-1");
    expect(acoes.limparHold).toHaveBeenCalledTimes(1);
  });

  it("sem hold, não tenta devolver nada", () => {
    const { acoes } = acoesFalsas();
    voltarPorHorarioOcupado(dados, { holdId: null, semPreferencia: false }, acoes);
    expect(acoes.devolverHold).not.toHaveBeenCalled();
    expect(acoes.limparHold).toHaveBeenCalledTimes(1);
  });
});

describe("F16: rascunhoAposHorarioOcupado", () => {
  const rascunho: BookingDraft = {
    shopId: "shop-1",
    shopSlug: "loja",
    serviceId: "s-1",
    serviceName: "Corte",
    professionalId: "p-1",
    professionalName: "Bia",
    date: "2026-12-20",
    time: "2026-12-20T13:00:00Z",
    duration: 30,
    price: 50,
  };

  it("tira o horário e mantém o dia e o profissional escolhido", () => {
    const novo = rascunhoAposHorarioOcupado(rascunho, false);
    expect(novo.time).toBeNull();
    expect(novo.date).toBe("2026-12-20");
    expect(novo.professionalId).toBe("p-1");
  });

  it("com 'sem preferência', o rascunho também volta sem profissional", () => {
    const novo = rascunhoAposHorarioOcupado(rascunho, true);
    expect(novo.time).toBeNull();
    expect(novo.professionalId).toBeNull();
    expect(novo.professionalName).toBe("Sem preferência");
    expect(novo.semPreferencia).toBe(true);
  });
});

describe("F16: recomecarContexto", () => {
  it("trocar o serviço ou o profissional apaga os dados, o aviso e o 'sem preferência'", () => {
    const acoes = {
      apagarDados: vi.fn(),
      desligarAviso: vi.fn(),
      esquecerSemPreferencia: vi.fn(),
    };
    recomecarContexto(acoes);
    expect(acoes.apagarDados).toHaveBeenCalledTimes(1);
    expect(acoes.desligarAviso).toHaveBeenCalledTimes(1);
    expect(acoes.esquecerSemPreferencia).toHaveBeenCalledTimes(1);
  });
});

// Ligação da rota (montá-la no DOM exige o app inteiro): só a presença das
// chamadas nos lugares certos; o comportamento está nos testes acima.
describe("F16: ligação na rota do agendamento", () => {
  const fonte = readFileSync(resolve(__dirname, "../../src/routes/agendar.$shopSlug.tsx"), "utf8");
  // o fim é procurado DEPOIS do início; marcador sumido falha com mensagem clara
  const trecho = (de: string, ate: string) => {
    const inicio = fonte.indexOf(de);
    expect(inicio, `marcador "${de}" não encontrado na rota`).toBeGreaterThanOrEqual(0);
    const fim = fonte.indexOf(ate, inicio);
    expect(fim, `marcador "${ate}" não encontrado depois de "${de}"`).toBeGreaterThan(inicio);
    return fonte.slice(inicio, fim);
  };

  it("a etapa de dados chama voltarPorHorarioOcupado e recebe os dados guardados", () => {
    const dadosEtapa = trecho("<PassoDeDadosSobDemanda", "</main>");
    expect(dadosEtapa).toContain("onHorarioOcupado={(dados) =>");
    expect(dadosEtapa).toContain("voltarPorHorarioOcupado(");
    expect(dadosEtapa).toContain("irParaEtapaDoHorario: () => setStep(3)");
    expect(dadosEtapa).toContain("dadosIniciais={dadosDigitados}");
    // a etapa 3 é a tela de data E horário: a grade de horários renderiza nela
    expect(fonte).toMatch(/\{step === 3 && service && date && \(\s*<StepTime/);
  });

  it("escolher o serviço e o profissional recomeça o contexto", () => {
    expect(trecho("<StepService", "<StepProfessional")).toContain("escolherServico(s, shop.id)");
    expect(trecho("async function escolherServico(", "setStep(unico ? 3 : 2)")).toContain(
      "novoAgendamento();",
    );
    expect(trecho("<StepProfessional", "<StepDate")).toContain("novoAgendamento();");
  });

  it("'sem preferência' vai para o rascunho e volta ao recarregar", () => {
    expect(fonte).toContain("semPreferencia: p === null,");
    expect(fonte).toContain(
      "setSemPreferencia(draft.semPreferencia === true || draft.professionalId === null)",
    );
  });

  it("o aviso some ao escolher outra data, trocar a data ou escolher outro horário", () => {
    // a escolha de data (lista de dias e "próximo dia com horário") passa por um só lugar
    expect(trecho("const escolherData", "const trocar")).toContain("setHorarioOcupado(false)");
    expect(trecho("<StepDate", "<StepTime")).toContain("onPick={escolherData}");
    const tempo = trecho("<StepTime", "<StepSummary");
    expect(tempo).toContain("onOutraData={escolherData}");
    expect(tempo.match(/setHorarioOcupado\(false\)/g)?.length).toBe(2);
  });
});
