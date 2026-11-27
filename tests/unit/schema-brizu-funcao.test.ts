import { describe, expect, it } from "vitest";
import { funcao } from "../support/schema-brizu";

describe("funcao() devolve a definição vigente, no schema certo", () => {
  it("public.x nunca recebe o corpo de private.x de mesmo nome", () => {
    const pub = funcao("public.brizu_recurso_liberado");
    expect(pub).not.toMatch(/function\s+private\./i);
  });

  it("cancel_appointment vigente é a da migração mais nova (avisos pós-transição)", () => {
    expect(funcao("public.cancel_appointment")).toContain("brizu.avisar_cliente");
  });
});
