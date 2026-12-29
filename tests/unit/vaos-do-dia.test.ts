import { describe, expect, it } from "vitest";
import { vaosEntreAtendimentos } from "@/lib/agenda/vaos-do-dia";

const as = (hora: string) => `2031-11-10T${hora}:00.000Z`;
const atendimento = (id: string, inicio: string, fim: string, status = "confirmed") => ({
  id,
  starts_at: as(inicio),
  ends_at: as(fim),
  status,
});
const cedo = new Date(as("06:00"));
const lidos = (vaos: Map<string, Date>) =>
  [...vaos].map(([id, quando]) => [id, quando.toISOString().slice(11, 16)]);

describe("vãos para encaixar", () => {
  it("só entre dois atendimentos, no fim do primeiro, em qualquer ordem de chegada", () => {
    const dia = [
      atendimento("c", "14:00", "15:00"),
      atendimento("a", "09:00", "10:00"),
      atendimento("b", "10:00", "11:00"),
    ];
    expect(lidos(vaosEntreAtendimentos(dia, cedo))).toEqual([["b", "11:00"]]);
    expect(lidos(vaosEntreAtendimentos(dia.slice(0, 1), cedo))).toEqual([]);
  });

  it("cancelado e falta não ocupam", () => {
    const dia = [
      atendimento("a", "09:00", "10:00"),
      atendimento("x", "10:00", "11:00", "canceled"),
      atendimento("y", "11:00", "12:00", "no_show"),
      atendimento("b", "12:00", "13:00"),
    ];
    expect(lidos(vaosEntreAtendimentos(dia, cedo))).toEqual([["a", "10:00"]]);
  });

  it("vão em curso vale a partir de agora; o que passou ou mal sobra, não aparece", () => {
    const dia = [atendimento("a", "09:00", "10:00"), atendimento("b", "11:00", "12:00")];
    expect(lidos(vaosEntreAtendimentos(dia, new Date(as("10:22"))))).toEqual([["a", "10:25"]]);
    expect(lidos(vaosEntreAtendimentos(dia, new Date(as("10:52"))))).toEqual([]);
    expect(lidos(vaosEntreAtendimentos(dia, new Date(as("11:30"))))).toEqual([]);
  });
});
