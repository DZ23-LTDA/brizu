// @vitest-environment jsdom
// F27-6 fatia 5: o interruptor é só de dona e gerência e grava na hora.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OrdemDoAgendamento } from "@/components/admin/ordem-do-agendamento";

const rpc = vi.fn();
let gerencia = true;
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getSession: () => Promise.resolve({ data: { session: { user: { id: "u1" } } } }) },
    rpc: (nome: string, args: unknown) =>
      nome === "is_shop_manager"
        ? Promise.resolve({ data: gerencia, error: null })
        : rpc(nome, args),
    from: () => {
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = () => q;
      q.maybeSingle = () =>
        Promise.resolve({ data: { booking_start_with_professional: false }, error: null });
      return q;
    },
  },
}));

const interruptor = () =>
  screen.findByRole("switch", { name: "Clientes escolhem primeiro o profissional" });

beforeEach(() => {
  gerencia = true;
  rpc.mockReset();
  rpc.mockResolvedValue({ data: true, error: null });
});
afterEach(cleanup);

describe("ordem do agendamento nos ajustes", () => {
  it("dona ou gerência liga e a escolha é gravada", async () => {
    render(<OrdemDoAgendamento shopId="l1" />);
    const botao = await interruptor();
    expect(botao.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(botao);
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith("brizu_definir_inicio_pelo_profissional", {
        _shop_id: "l1",
        _valor: true,
      }),
    );
    expect(botao.getAttribute("aria-checked")).toBe("true");
  });

  it("falha ao gravar volta o interruptor", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "caiu" } });
    render(<OrdemDoAgendamento shopId="l1" />);
    const botao = await interruptor();
    fireEvent.click(botao);
    await waitFor(() => expect(botao.getAttribute("aria-checked")).toBe("false"));
  });

  it("quem não é dona nem gerência não vê", async () => {
    gerencia = false;
    const { container } = render(<OrdemDoAgendamento shopId="l1" />);
    await new Promise((ok) => setTimeout(ok, 20));
    expect(container.textContent).toBe("");
  });
});
