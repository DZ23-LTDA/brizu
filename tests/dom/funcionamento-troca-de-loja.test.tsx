import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

// Funcionamento com duas unidades: a data e o horário preparados numa não podem ser gravados na outra.
const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  loja: "loja-a",
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return opcoes;
  },
  Link: ({ children }: { children: ReactNode }) => <a href="/x">{children}</a>,
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: { id: mocks.loja }, shopId: mocks.loja, loading: false }),
}));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({
    contexts: ["loja-a", "loja-b"].map((shopId) => ({ kind: "admin", shopId, role: "owner" })),
  }),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/components/admin/copiar-horario", () => ({ CopiarHorario: () => null }));
vi.mock("@/components/admin/feriados-regionais-da-loja", () => ({
  FeriadosRegionaisDaLoja: () => null,
}));
vi.mock("@/components/admin/feriados-da-loja", () => ({
  FeriadosDaLoja: ({ onHorarioEspecial }: { onHorarioEspecial: (dia: string) => void }) => (
    <button type="button" onClick={() => onHorarioEspecial("2099-12-24")}>
      atalho do feriado
    </button>
  ),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: () => Promise.resolve({ data: [], error: null }),
    from: () => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "order"]) q[m] = () => q;
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok);
      return q;
    },
  },
}));

await import("@/routes/_authenticated/admin/funcionamento");

afterEach(cleanup);

const campo = (rotulo: string) => screen.getByLabelText(rotulo) as HTMLInputElement;

describe("Funcionamento: trocar de estabelecimento", () => {
  it("zera a data e o horário digitado no horário especial, também na volta", async () => {
    const Tela = mocks.componente!;
    const { rerender } = render(<Tela />);
    fireEvent.click(screen.getByRole("button", { name: "atalho do feriado" }));
    await screen.findByLabelText("Abre");
    expect(campo("Data").value).toBe("2099-12-24");
    fireEvent.change(campo("Abre"), { target: { value: "09:00" } });
    fireEvent.change(campo("Fecha"), { target: { value: "14:00" } });

    for (const loja of ["loja-b", "loja-a"]) {
      mocks.loja = loja;
      rerender(<Tela />);
      await screen.findByLabelText("Abre");
      expect([campo("Data").value, campo("Abre").value, campo("Fecha").value]).toEqual([
        "",
        "",
        "",
      ]);
    }
  });
});
