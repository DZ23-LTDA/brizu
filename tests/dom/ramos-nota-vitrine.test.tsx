import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const gravar = vi.hoisted(() => ({ update: vi.fn(), eq: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({
      update: (v: unknown) => {
        gravar.update(v);
        return { eq: (...a: unknown[]) => (gravar.eq(...a), Promise.resolve({ error: null })) };
      },
    }),
  },
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { RamosEditor } from "@/components/shop/ramos-editor";
import { NOTA_RAMO_DESCONTINUADO, NOTA_RAMO_FORA_DA_VITRINE } from "@/lib/loja/ramos";

const caixa = (id: string) =>
  document.querySelector(`input[name="ramo"][value="${id}"]`) as HTMLInputElement | null;

describe("Ajustes > ramos: ramo fora da vitrine e ramos descontinuados", () => {
  it("só o Pilates e personal traz a nota; Aulas e Cursos não são oferecidos", () => {
    render(<RamosEditor shopId="loja-1" ramosAtuais={["salao"]} />);

    expect(screen.getAllByText(NOTA_RAMO_FORA_DA_VITRINE)).toHaveLength(1);
    expect(screen.getByText("Pilates, personal e treino individual com hora marcada")).toBeTruthy();
    expect(caixa("aulas")).toBeNull();
    expect(caixa("cursos")).toBeNull();
    expect(screen.queryByText("Cursos e escolas")).toBeNull();

    const academia = caixa("academia")!;
    expect(academia.checked).toBe(false);
    fireEvent.click(academia);
    expect(academia.checked).toBe(true);
    const nota = document.getElementById(academia.getAttribute("aria-describedby") ?? "");
    expect(nota?.textContent).toBe(NOTA_RAMO_FORA_DA_VITRINE);
    expect(caixa("salao")!.getAttribute("aria-describedby")).toBeNull();
  });

  it("loja que já tem o ramo Aulas o vê marcado, sem a nota da vitrine, e pode desmarcá-lo", async () => {
    render(<RamosEditor shopId="loja-1" ramosAtuais={["aulas", "salao"]} />);

    const aulas = caixa("aulas")!;
    expect(aulas.checked).toBe(true);
    expect(screen.getByText(NOTA_RAMO_DESCONTINUADO)).toBeTruthy();
    // a nota da vitrine é só do Pilates e personal; a das Aulas é a de descontinuado
    expect(screen.getAllByText(NOTA_RAMO_FORA_DA_VITRINE)).toHaveLength(1);
    const nota = document.getElementById(aulas.getAttribute("aria-describedby") ?? "");
    expect(nota?.textContent).toBe(NOTA_RAMO_DESCONTINUADO);
    expect(caixa("cursos")).toBeNull();
    fireEvent.click(aulas);
    // desmarcar não faz o ramo sumir: dá para desfazer o clique sem recarregar
    expect(caixa("aulas")!.checked).toBe(false);
    fireEvent.click(caixa("aulas")!);
    expect(caixa("aulas")!.checked).toBe(true);
    fireEvent.click(caixa("aulas")!);
    expect(caixa("aulas")!.checked).toBe(false);
    // e a saída é gravada: só o ramo que ficou vai para o banco
    fireEvent.click(screen.getByRole("button", { name: /Salvar ramos/ }));
    await waitFor(() => expect(gravar.update).toHaveBeenCalledWith({ ramos: ["salao"] }));
    expect(gravar.eq).toHaveBeenCalledWith("id", "loja-1");
  });
});
