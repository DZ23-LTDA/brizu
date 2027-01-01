import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/* R64 V6: "Corrigir funções" escolhe numa lista fechada e mostra o que o servidor confirmou. */
const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  corrigir: vi.fn(),
  sucesso: vi.fn(),
  erro: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return opcoes;
  },
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("sonner", () => ({ toast: { success: mocks.sucesso, error: mocks.erro } }));
vi.mock("@/lib/plataforma/platform-centers.functions", () => ({
  platformListShopsEnriched: async () => ({ items: [] }),
}));
vi.mock("@/lib/plataforma/platform-ops.functions", () => ({
  platformRecoveryRecreateOwner: vi.fn(),
  platformRecoveryResetFlags: vi.fn(),
  platformRecoveryFixRoles: (a: unknown) => mocks.corrigir(a),
}));

await import("@/routes/_authenticated/platform.recovery");

const CONTA = "33333333-3333-4333-8333-333333333333";
const botao = () => screen.getByRole("button", { name: "Aplicar funções" }) as HTMLButtonElement;

function montar() {
  const Tela = mocks.componente!;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Tela />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mocks.corrigir.mockReset();
  mocks.sucesso.mockReset();
  mocks.erro.mockReset();
  montar();
});

describe("corrigir funções da conta", () => {
  it("só libera com o ID completo e ao menos uma função; papel não é texto livre", () => {
    expect(botao().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("ID do usuário"), { target: { value: "3333" } });
    expect(screen.getByText(/Este ID não está completo/)).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Dono" }));
    expect(botao().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("ID do usuário"), { target: { value: CONTA } });
    expect(botao().disabled).toBe(false);
    fireEvent.click(screen.getByRole("checkbox", { name: "Dono" }));
    expect(botao().disabled).toBe(true);
  });

  it("diz com que funções a conta ficou, segundo o servidor", async () => {
    mocks.corrigir.mockResolvedValue({ ok: true, roles: ["manager", "owner"] });
    fireEvent.change(screen.getByLabelText("ID do usuário"), { target: { value: ` ${CONTA} ` } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Dono" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Gerente" }));
    fireEvent.click(botao());
    await waitFor(() =>
      expect(mocks.sucesso).toHaveBeenCalledWith("Funções da conta agora: Gerente, Dono"),
    );
    expect(mocks.corrigir).toHaveBeenCalledWith({
      data: { user_id: CONTA, roles: ["owner", "manager"] },
    });
  });

  it("recusa do último super_admin aparece na tela, sem sucesso", async () => {
    const texto = "Esta é a única conta de Super Admin que consegue entrar. Nada mudou.";
    mocks.corrigir.mockRejectedValue(new Error(texto));
    fireEvent.change(screen.getByLabelText("ID do usuário"), { target: { value: CONTA } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Dono" }));
    fireEvent.click(botao());
    await waitFor(() => expect(mocks.erro).toHaveBeenCalledWith(texto));
    expect(mocks.sucesso).not.toHaveBeenCalled();
  });
});
