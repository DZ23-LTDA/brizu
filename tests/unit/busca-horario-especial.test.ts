import { describe, expect, it } from "vitest";

import { funcao } from "../support/schema-brizu";

// 20261124003703. Confere o texto VIGENTE: uma migração futura que volte a ler só o horário da semana faz o teste falhar.
const dia = funcao("public.brizu_catalogo_atende_no_dia");

describe("busca por data e horário especial (003703)", () => {
  it("a data especial abre o dia fechado na semana, e só é lida nele", () => {
    expect(dia).toMatch(
      /business_hours AS h[\s\S]*\) OR private\.brizu_tem_horario_especial\(dia\.id, _data\)\)/,
    );
    expect(funcao("private.brizu_tem_horario_especial")).toContain(
      "public.brizu_horarios_especiais AS e WHERE e.shop_id = _shop_id AND e.dia = _dia",
    );
    // a régua das reservas em toda loja dobrou o tempo da busca na medição com 5 mil lojas
    expect(dia).not.toContain("brizu_janelas_do_dia");
  });

  it("dia fechado continua vencendo", () => {
    expect(dia).toContain("barber_schedule_blocks");
  });
});
