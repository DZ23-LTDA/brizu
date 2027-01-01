import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

import { filtroDeAgendamentosDoUsuario } from "@/lib/cliente/ids-de-cliente-do-usuario";

const USUARIO = "11111111-1111-4111-8111-111111111111";
const FICHA_A = "22222222-2222-4222-8222-222222222222";
const FICHA_B = "33333333-3333-4333-8333-333333333333";

describe("filtroDeAgendamentosDoUsuario (/app: fichas + agendado_por)", () => {
  it("sem ficha própria ainda traz o que o usuário agendou logado", () => {
    expect(filtroDeAgendamentosDoUsuario(USUARIO, [])).toBe(`agendado_por.eq.${USUARIO}`);
  });

  it("com fichas: as fichas OU agendado_por", () => {
    expect(filtroDeAgendamentosDoUsuario(USUARIO, [FICHA_A, FICHA_B])).toBe(
      `agendado_por.eq.${USUARIO},client_id.in.(${FICHA_A},${FICHA_B})`,
    );
  });

  it("conta que não é UUID ou ficha com vírgula, parêntese ou aspas: lança, nunca filtra sem escopo", () => {
    expect(() => filtroDeAgendamentosDoUsuario("x,client_id.not.is.null", [])).toThrow();
    expect(() => filtroDeAgendamentosDoUsuario(USUARIO, ["a),(b"])).toThrow();
    expect(() => filtroDeAgendamentosDoUsuario(USUARIO, ['a"b'])).toThrow();
  });
});
