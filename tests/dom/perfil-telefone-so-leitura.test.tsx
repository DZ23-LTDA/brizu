import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * F23, risco R4 (decisão do orquestrador, 2026-12-09): no /app/perfil o
 * telefone fica só leitura até existir a troca com código. Salvar grava só o
 * nome; o telefone nunca vai na gravação.
 */
const estado = vi.hoisted(() => ({
  gravacoes: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/integrations/supabase/client", () => {
  const leitura = {
    select: () => leitura,
    eq: () => leitura,
    limit: () => leitura,
    maybeSingle: async () => ({
      data: { id: "c1", name: "Ana", phone: "61999990000" },
      error: null,
    }),
  };
  return {
    supabase: {
      from: () => ({
        ...leitura,
        update: (patch: Record<string, unknown>) => {
          estado.gravacoes.push(patch);
          return { eq: async () => ({ error: null }) };
        },
      }),
      rpc: async () => ({ data: 0, error: null }),
    },
  };
});
// o mesmo objeto de usuário a cada render, como no app (um novo recarregaria a página)
const USUARIO = vi.hoisted(() => ({ user: { id: "u1" } }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => USUARIO }));
vi.mock("@/components/perfil/foto-de-perfil", () => ({ FotoDePerfil: () => null }));
vi.mock("@/components/conta/cartao-excluir-conta", () => ({ CartaoExcluirConta: () => null }));
vi.mock("@/components/conta/cartao-passkeys", () => ({ CartaoPasskeys: () => null }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: Record<string, unknown>) => opcoes,
}));

import { Route } from "@/routes/_authenticated/app/perfil";

function renderizar() {
  const Pagina = (Route as unknown as { component: () => React.ReactElement }).component;
  return render(<Pagina />);
}

beforeEach(() => {
  estado.gravacoes = [];
});
afterEach(cleanup);

describe("/app/perfil: telefone só leitura", () => {
  it("mostra o telefone sem deixar editar e explica como trocar", async () => {
    renderizar();
    const telefone = (await screen.findByLabelText("Telefone")) as HTMLInputElement;
    expect(telefone.value).toBe("61999990000");
    expect(telefone.readOnly).toBe(true);
    expect(screen.getByText("Para trocar o telefone, fale com a loja.")).toBeTruthy();
    expect(telefone.getAttribute("aria-describedby")).toBe("perfil-telefone-ajuda");
  });

  it("salvar grava só o nome, nunca o telefone", async () => {
    renderizar();
    const nome = (await screen.findByLabelText("Nome")) as HTMLInputElement;
    fireEvent.change(nome, { target: { value: "Ana Paula" } });
    // mesmo que alguém force o valor no campo, ele não vai na gravação
    fireEvent.change(screen.getByLabelText("Telefone"), { target: { value: "61911112222" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(estado.gravacoes).toHaveLength(1));
    expect(estado.gravacoes[0]).toEqual({ name: "Ana Paula" });
  });
});
