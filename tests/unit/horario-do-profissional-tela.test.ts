import { describe, expect, it } from "vitest";

import type { DiaEditavel } from "@/lib/agenda/expediente/expediente-da-semana";
import {
  avisoDoTurno,
  corpoDoHorario,
  erroDoTurno,
  horasDoDia,
  semanaDoProfissional,
} from "@/lib/agenda/expediente/horario-do-profissional";

const dia = (open: string, close: string, breakStart = "", breakEnd = ""): DiaEditavel => ({
  weekday: 1,
  existe: true,
  closed: false,
  open,
  close,
  breakStart,
  breakEnd,
});
const folga: DiaEditavel = { ...dia("", ""), closed: true };
const comercial = dia("09:00", "19:00");
const noite = dia("18:00", "02:00");

describe("o que impede salvar o dia de quem atende", () => {
  // os mesmos casos de tests/sql/horario-do-profissional.sql
  it.each([
    ["de trás para frente", dia("18:00", "09:00"), comercial, /fim vem antes do início/],
    ["intervalo antes", dia("13:00", "19:00", "12:00", "14:00"), comercial, /dentro do horário/],
    ["intervalo invertido", dia("13:00", "19:00", "15:00", "14:00"), comercial, /dentro do hor/],
    ["intervalo depois", dia("13:00", "19:00", "18:00", "20:00"), comercial, /dentro do horário/],
    ["intervalo de madrugada", dia("20:00", "02:00", "03:00", "04:00"), noite, /dentro do hor/],
    ["início igual ao fim", dia("09:00", "09:00"), comercial, /início e o fim não podem/],
    ["sem as horas", dia("", ""), comercial, /Informe o início e o fim/],
  ])("%s", (_caso, d, loja, texto) => {
    expect(erroDoTurno(d, loja)).toMatch(texto);
  });

  it.each([
    ["além do funcionamento", dia("07:00", "22:00", "12:00", "13:00"), comercial],
    ["até a meia-noite", dia("13:00", "00:00"), comercial],
    ["vira a noite com o estabelecimento", dia("20:00", "02:00", "23:30", "00:30"), noite],
    ["folga", folga, comercial],
  ])("aceita: %s", (_caso, d, loja) => {
    expect(erroDoTurno(d, loja)).toBeNull();
  });
});

describe("o aviso de horário além do funcionamento", () => {
  it("diz as horas do estabelecimento, ou que ele não abre no dia", () => {
    expect(avisoDoTurno(dia("07:00", "12:00"), comercial)).toContain("das 09:00 às 19:00");
    expect(avisoDoTurno(dia("13:00", "20:00"), comercial)).toContain("das 09:00 às 19:00");
    expect(avisoDoTurno(comercial, folga)).toContain("não abre neste dia");
  });

  it("não aparece quando cabe, nem na folga", () => {
    expect(avisoDoTurno(dia("13:00", "19:00"), comercial)).toBeNull();
    expect(avisoDoTurno(dia("20:00", "01:00"), noite)).toBeNull();
    expect(avisoDoTurno(folga, comercial)).toBeNull();
  });
});

it("ida e volta: o que foi gravado volta igual, e a folga vai sem horas", () => {
  const corpo = corpoDoHorario([dia("13:00", "19:00", "15:00", "15:30"), { ...folga, weekday: 2 }]);
  expect(corpo).toEqual([
    {
      weekday: 1,
      trabalha: true,
      inicio: "13:00",
      fim: "19:00",
      pausa_inicio: "15:00",
      pausa_fim: "15:30",
    },
    { weekday: 2, trabalha: false },
  ]);
  const lidos = semanaDoProfissional([
    {
      weekday: 1,
      trabalha: true,
      inicio: "13:00",
      fim: "19:00",
      pausa_inicio: "15:00",
      pausa_fim: "15:30",
    },
  ]);
  expect(lidos).toHaveLength(7);
  expect(horasDoDia(lidos[0]!, "Não trabalha")).toBe(
    "13:00 às 19:00, intervalo das 15:00 às 15:30",
  );
  expect(horasDoDia(lidos[1]!, "Não trabalha")).toBe("Não trabalha");
});
