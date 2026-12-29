/**
 * R61, a mãe de dois filhos (27/12): quando o horário é de outra pessoa, cada aviso diz
 * de quem é, só com o primeiro nome. Ficha a conferir (número trocado) não leva nome nenhum.
 */
import { describe, expect, it } from "vitest";
import { atendidoNoAviso } from "@/lib/atendimento/atendido-no-aviso";
import { quemNoHorario } from "@/components/agenda/quem-no-horario";
import { textoDoLembrete } from "@/lib/lembrete-texto";
import {
  cancelamentoDeHorario,
  confirmacaoDeHorario,
  confirmacaoDeSerie,
} from "@/lib/atendimento/mensagens-whatsapp";
import { montarEmailDeLembrete } from "@/lib/avisos/email-de-lembrete";

describe("atendidoNoAviso: o nome de quem vai ser atendido", () => {
  it.each([
    ["Pedro Henrique Souza", "Ana", "Pedro"],
    ["  *Pedro*  ", "Ana", "Pedro"],
    ["João", "Ana Maria", "João"],
    ["Maximiliano-Bartolomeu Alcântara", null, "Maximiliano-Bartolo…"],
  ])("%j (ficha %j): %j", (atendido, dono, esperado) => {
    expect(atendidoNoAviso({ atendido, dono })).toBe(esperado);
  });

  it.each([
    ["sem atendido", { atendido: null, dono: "Ana" }],
    ["vazio", { atendido: "   ", dono: "Ana" }],
    ["sem letra (o telefone como nome)", { atendido: "61 99999-0000", dono: "Ana" }],
    ["o próprio dono da ficha", { atendido: "Ana Souza", dono: "ana" }],
    ["o próprio dono, com acento diferente", { atendido: "José", dono: "Jose Silva" }],
    ["horário a conferir (número trocado)", { atendido: "Pedro", dono: "Ana", aConferir: true }],
  ])("%s: nome nenhum", (_caso, entrada) => {
    expect(atendidoNoAviso(entrada)).toBeNull();
  });
});

describe("quemNoHorario: no cartão, quem senta na cadeira vem primeiro", () => {
  it("horário do filho: 'Pedro', com 'por Ana Souza' embaixo", () => {
    expect(
      quemNoHorario({ atendido_nome: "Pedro Henrique", client: { name: "Ana Souza" } }, "Cliente"),
    ).toEqual({ principal: "Pedro", por: "Ana Souza", rotulo: "Pedro, por Ana Souza" });
  });

  it("horário da própria ficha: o nome da ficha, sem 'por'", () => {
    expect(
      quemNoHorario({ atendido_nome: null, client: { name: "Ana Souza" } }, "Cliente"),
    ).toEqual({
      principal: "Ana Souza",
      por: null,
      rotulo: "Ana Souza",
    });
    expect(quemNoHorario({ client: null }, "Paciente").principal).toBe("Paciente");
  });

  it("quem não lê a ficha (client nulo) não vê o nome do atendido", () => {
    expect(quemNoHorario({ atendido_nome: "Pedro", client: null }, "Cliente")).toEqual({
      principal: "Cliente",
      por: null,
      rotulo: "Cliente",
    });
  });

  it("nome da ficha ainda não lido: só o atendido, sem 'por Cliente'", () => {
    expect(
      quemNoHorario({ atendido_nome: "Pedro", client: { name: undefined } }, "Cliente"),
    ).toEqual({
      principal: "Pedro",
      por: null,
      rotulo: "Pedro",
    });
  });
});

describe("quemNoHorario: atendimento sem ficha (client_id nulo)", () => {
  it("com o nome de quem chegou: só o nome, sem 'por'", () => {
    expect(
      quemNoHorario({ client_id: null, atendido_nome: "Pedro Henrique", client: null }, "Aluno"),
    ).toEqual({ principal: "Pedro Henrique", por: null, rotulo: "Pedro Henrique" });
  });

  it("sem nome: a palavra do ramo", () => {
    expect(quemNoHorario({ client_id: null, atendido_nome: "  " }, "Aluno")).toEqual({
      principal: "Aluno",
      por: null,
      rotulo: "Aluno",
    });
  });
});

describe("os avisos por WhatsApp dizem de quem é o horário", () => {
  const lembrete = {
    cliente: "Ana",
    loja: { name: "Studio X" },
    quando: "amanhã",
    dataHora: "sáb, 27/12 às 10:00",
    temConta: false,
    origem: "https://brizu.test",
    linkDoHorario: "https://brizu.test/h/abc",
  };

  it("lembrete do filho: 'Pedro tem horário', e o link diz de quem é", () => {
    const t = textoDoLembrete({ ...lembrete, atendido: "Pedro" });
    expect(t).toContain("Olá Ana! Lembrete: Pedro tem horário em Studio X amanhã");
    expect(t).toContain("Ver, remarcar ou cancelar o horário de Pedro: https://brizu.test/h/abc");
  });

  it("lembrete da própria ficha continua igual", () => {
    const t = textoDoLembrete(lembrete);
    expect(t).toContain("Lembrete: você tem horário em Studio X");
    expect(t).toContain("Ver, remarcar ou cancelar seu horário:");
  });

  it("lembrete a conferir: nem o nome da ficha nem o do atendido", () => {
    const t = textoDoLembrete({ ...lembrete, atendido: "Pedro", aConferir: true });
    expect(t).not.toContain("Pedro");
    expect(t).not.toContain("Ana");
    expect(t).toContain("Olá! Lembrete: você tem horário");
  });

  it("confirmação e cancelamento do filho dizem de quem é", () => {
    expect(
      confirmacaoDeHorario({
        nome: "Ana",
        loja: "Studio X",
        quando: "sáb, 27/12 às 10:00",
        atendido: "Pedro",
        linkDoHorario: "https://brizu.test/h/abc",
      }),
    ).toBe(
      "Olá Ana! O horário de Pedro em Studio X está confirmado para sáb, 27/12 às 10:00. Até lá!\nVer, remarcar ou cancelar o horário de Pedro: https://brizu.test/h/abc",
    );
    expect(
      cancelamentoDeHorario({ nome: "Ana", loja: "Studio X", quando: "sáb", atendido: "Lia" }),
    ).toBe(
      "Olá Ana, o agendamento de Lia em Studio X para sáb foi cancelado. Para marcar outro horário, responda esta mensagem.",
    );
    expect(confirmacaoDeHorario({ nome: "Ana", loja: "Studio X", quando: "sáb" })).toContain(
      "Seu horário em Studio X",
    );
  });
});

describe("o e-mail e o aviso no aparelho dizem de quem é o horário", () => {
  const BASE = {
    tipo: "reminder_24h" as const,
    estabelecimento: "Studio X",
    servico: "Corte infantil",
    inicio: "2026-12-30T17:00:00Z",
    fuso: "America/Sao_Paulo",
    nome: "Ana",
    agora: new Date("2026-12-29T17:00:00Z"),
    linkSair: "https://brizu.test/sair",
  };

  it("horário do filho: o assunto, o texto e a tabela trazem o nome", () => {
    const e = montarEmailDeLembrete({ ...BASE, atendido: "Pedro" });
    expect(e.subject).toBe("Lembrete: o horário de Pedro amanhã às 14:00 em Studio X");
    expect(e.text).toContain("Este é um lembrete do horário de Pedro.");
    expect(e.text).toContain("Para: Pedro");
    expect(e.html).toContain("<strong>Pedro</strong>");
  });

  it("horário da própria ficha: igual a antes", () => {
    const e = montarEmailDeLembrete(BASE);
    expect(e.subject).toBe("Lembrete: seu horário amanhã às 14:00 em Studio X");
    expect(e.text).toContain("Este é um lembrete do seu horário.");
    expect(e.text).not.toContain("Para:");
  });

  it("nome com marcação não vira HTML", () => {
    const e = montarEmailDeLembrete({ ...BASE, atendido: "<b>Pedro</b>" });
    expect(e.html).not.toContain("<b>Pedro</b>");
  });
});

describe("confirmação da série: a de outra pessoa diz de quem é", () => {
  const base = { nome: "Ana", loja: "Studio", atendido: "Pedro" };
  it.each([
    [[], "Olá Ana! Os horários de Pedro em Studio estão confirmados. Até lá!"],
    [
      ["10/12 às 14:30"],
      "Olá Ana! O horário de Pedro em Studio está confirmado para 10/12 às 14:30. Até lá!",
    ],
    [
      ["10/12 às 14:30", "17/12 às 14:30"],
      "Olá Ana! Os 2 horários de Pedro em Studio estão confirmados: 10/12 às 14:30; 17/12 às 14:30. Até lá!",
    ],
  ])("%j", (datas, esperado) => {
    expect(confirmacaoDeSerie({ ...base, datas })).toBe(esperado);
  });

  it("sem atendido: igual a antes", () => {
    expect(confirmacaoDeSerie({ nome: "Ana", loja: "Studio", datas: ["10/12 às 14:30"] })).toBe(
      "Olá Ana! Seu horário em Studio está confirmado para 10/12 às 14:30. Até lá!",
    );
  });
});
