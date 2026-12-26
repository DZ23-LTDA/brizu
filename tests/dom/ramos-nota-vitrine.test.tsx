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
import { NOTA_RAMO_FORA_DA_VITRINE } from "@/lib/loja/ramos";

const caixa = (id: string) =>
  document.querySelector(`input[name="ramo"][value="${id}"]`) as HTMLInputElement | null;

describe("Ajustes > ramos: Pilates e personal e o que não é mais oferecido", () => {
  it("só o Pilates e personal traz a nota; Aulas e Cursos não existem mais", async () => {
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

    // e a escolha é gravada, na ordem marcada
    fireEvent.click(screen.getByRole("button", { name: /Salvar ramos/ }));
    await waitFor(() =>
      expect(gravar.update).toHaveBeenCalledWith({ ramos: ["salao", "academia"] }),
    );
    expect(gravar.eq).toHaveBeenCalledWith("id", "loja-1");
  });

  it("loja com um id de ramo antigo no banco abre sem ele e grava só os ramos conhecidos", async () => {
    gravar.update.mockClear();
    render(<RamosEditor shopId="loja-2" ramosAtuais={["aulas", "salao"]} />);
    expect(caixa("aulas")).toBeNull();
    expect(caixa("salao")!.checked).toBe(true);
    fireEvent.click(caixa("nails")!);
    fireEvent.click(screen.getByRole("button", { name: /Salvar ramos/ }));
    await waitFor(() => expect(gravar.update).toHaveBeenCalledWith({ ramos: ["salao", "nails"] }));
  });
});
