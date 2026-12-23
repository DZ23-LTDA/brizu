import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { RamosEditor } from "@/components/shop/ramos-editor";
import { NOTA_RAMO_FORA_DA_VITRINE } from "@/lib/loja/ramos";

describe("Ajustes > ramos: nota nos ramos fora da vitrine", () => {
  it("academia, aulas e cursos trazem a nota e só eles; a caixa segue marcável", () => {
    render(<RamosEditor shopId="loja-1" ramosAtuais={["salao"]} />);

    const notas = screen.getAllByText(NOTA_RAMO_FORA_DA_VITRINE);
    expect(notas).toHaveLength(3);

    for (const id of ["academia", "aulas", "cursos"]) {
      const caixa = document.querySelector(`input[name="ramo"][value="${id}"]`) as HTMLInputElement;
      expect(caixa).not.toBeNull();
      expect(caixa.disabled).toBe(false);
      expect(caixa.checked).toBe(false);
      fireEvent.click(caixa);
      expect(caixa.checked).toBe(true);
      const nota = document.getElementById(caixa.getAttribute("aria-describedby") ?? "");
      expect(nota?.textContent).toBe(NOTA_RAMO_FORA_DA_VITRINE);
    }

    const salao = document.querySelector('input[name="ramo"][value="salao"]') as HTMLInputElement;
    expect(salao.getAttribute("aria-describedby")).toBeNull();
  });
});
