import { describe, expect, it } from "vitest";

import {
  alternarDia,
  corpoDoSalvar,
  diasAlterados,
  erroDoDia,
  nomesDosDias,
  semanaDasLinhas,
} from "@/lib/agenda/expediente/expediente-da-semana";

const linha = (
  weekday: number,
  abre: string | null,
  fecha: string | null,
  closed = false,
  ini: string | null = null,
  fim: string | null = null,
) => ({
  weekday,
  opens_at: abre,
  closes_at: fecha,
  break_start: ini,
  break_end: fim,
  closed,
});

describe("a semana do banco para a tela", () => {
  it("sete dias, de segunda a domingo; o dia sem linha aparece fechado e sem horas", () => {
    const s = semanaDasLinhas([linha(1, "09:00:00", "19:00:00", false, "12:00:00", "13:00:00")]);
    expect(s.map((d) => d.weekday)).toEqual([1, 2, 3, 4, 5, 6, 0]);
    expect(s[0]).toEqual({
      weekday: 1,
      existe: true,
      closed: false,
      open: "09:00",
      close: "19:00",
      breakStart: "12:00",
      breakEnd: "13:00",
    });
    expect(s[1]).toMatchObject({ weekday: 2, existe: false, closed: true, open: "", close: "" });
  });

  it("reabrir um dia sem horário começa num padrão editável; fechar não inventa horário", () => {
    const fechado = semanaDasLinhas([])[0]!;
    expect(alternarDia(fechado, true)).toMatchObject({
      closed: false,
      open: "09:00",
      close: "18:00",
    });
    const aberto = alternarDia(fechado, true);
    expect(alternarDia(aberto, false)).toMatchObject({
      closed: true,
      open: "09:00",
      close: "18:00",
    });
  });
});

describe("erro do dia (a regra única)", () => {
  const dia = (abre: string, fecha: string, extra: object = {}) => ({
    ...semanaDasLinhas([linha(1, abre, fecha)])[0]!,
    ...extra,
  });
  it("válidos: comum, passa da meia-noite, 00:00 e dia fechado", () => {
    expect(erroDoDia(dia("09:00", "19:00"))).toBeNull();
    expect(erroDoDia(dia("18:00", "02:00"))).toBeNull();
    expect(erroDoDia(dia("09:00", "00:00"))).toBeNull();
    expect(erroDoDia(dia("09:00", "09:00", { closed: true }))).toBeNull();
  });
  it("abertura igual ao fechamento: horário inválido, corrija", () => {
    expect(erroDoDia(dia("09:00", "09:00"))).toMatch(/^Horário inválido: corrija\./);
  });
  it("dia aberto sem uma das horas, e intervalo pela metade ou igual", () => {
    expect(erroDoDia(dia("", "18:00"))).toBe("Informe a abertura e o fechamento.");
    expect(erroDoDia(dia("09:00", "18:00", { breakStart: "12:00" }))).toMatch(/início e fim/);
    expect(erroDoDia(dia("09:00", "18:00", { breakStart: "12:00", breakEnd: "12:00" }))).toMatch(
      /não podem ser iguais/,
    );
    expect(erroDoDia(dia("09:00", "18:00", { breakStart: "12:00", breakEnd: "13:00" }))).toBeNull();
  });
});

describe("o que mudou e o corpo do salvar", () => {
  const lidos = semanaDasLinhas([
    linha(1, "09:00", "19:00"),
    linha(2, "09:00", "19:00", true, "12:00", "13:00"),
  ]);

  it("só os dias alterados, sem o intervalo quando a tela não o edita", () => {
    const editados = lidos.map((d) => (d.weekday === 1 ? { ...d, close: "02:00" } : d));
    expect(diasAlterados(editados, lidos, false).map((d) => d.weekday)).toEqual([1]);
    // o intervalo só conta quando a tela o edita
    const comPausa = lidos.map((d) =>
      d.weekday === 1 ? { ...d, breakStart: "12:00", breakEnd: "13:00" } : d,
    );
    expect(diasAlterados(comPausa, lidos, false)).toEqual([]);
    expect(diasAlterados(comPausa, lidos, true).map((d) => d.weekday)).toEqual([1]);
  });

  it("o corpo leva o 'antes' do que a tela leu (null se o dia não tinha linha) e o intervalo só quando editado", () => {
    const editados = lidos.map((d) =>
      d.weekday === 1
        ? { ...d, close: "02:00" }
        : d.weekday === 3
          ? { ...d, closed: false, open: "10:00", close: "18:00" }
          : d,
    );
    const alterados = diasAlterados(editados, lidos, false);
    expect(corpoDoSalvar(alterados, lidos, false)).toEqual([
      {
        weekday: 1,
        opens_at: "09:00",
        closes_at: "02:00",
        closed: false,
        antes: { open: "09:00", close: "19:00", closed: false },
      },
      { weekday: 3, opens_at: "10:00", closes_at: "18:00", closed: false, antes: null },
    ]);
    const comPausa = corpoDoSalvar(alterados, lidos, true);
    expect(comPausa[0]).toMatchObject({ break_start: "", break_end: "" });
  });

  it("com o intervalo editado, o 'antes' leva o intervalo lido (duas telas não apagam a mudança uma da outra)", () => {
    const comIntervalo = semanaDasLinhas([linha(1, "09:00", "19:00", false, "12:00", "13:00")]);
    const editados = comIntervalo.map((d) => (d.weekday === 1 ? { ...d, close: "20:00" } : d));
    const [dia] = corpoDoSalvar(diasAlterados(editados, comIntervalo, true), comIntervalo, true);
    expect(dia?.antes).toEqual({
      open: "09:00",
      close: "19:00",
      closed: false,
      break_start: "12:00",
      break_end: "13:00",
    });
    expect(dia).toMatchObject({ break_start: "12:00", break_end: "13:00" });
  });

  it("dia fechado com horas nulas: o 'antes' leva vazio, que o banco lê como nulo (sem erro de conversão)", () => {
    const lidos = semanaDasLinhas([linha(0, null, null, true)]);
    const editados = lidos.map((d) =>
      d.weekday === 0 ? { ...d, closed: false, open: "09:00", close: "13:00" } : d,
    );
    const [dia] = corpoDoSalvar(diasAlterados(editados, lidos, true), lidos, true);
    expect(dia?.antes).toEqual({
      open: "",
      close: "",
      closed: true,
      break_start: "",
      break_end: "",
    });
  });

  it("nomes dos dias para a mensagem de conflito", () => {
    expect(nomesDosDias([1, 0])).toBe("Segunda, Domingo");
  });
});
