import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

// O botão "Novo" da Agenda é a alternativa de alvo grande à grade densa (24 px): por isso o
// diálogo precisa deixar escolher o profissional quando a loja tem mais de um.

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/components/ui/dialog", () => {
  const Passa = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Dialog: ({ open, children }: { open: boolean; children?: ReactNode }) =>
      open ? <div role="dialog">{children}</div> : null,
    DialogContent: Passa,
    DialogFooter: Passa,
    DialogHeader: Passa,
    DialogTitle: Passa,
  };
});
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "or", "filter", "order", "limit"]) q[m] = () => q;
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok);
      return q;
    },
    rpc: () => Promise.resolve({ data: null, error: null }),
  },
}));
vi.mock("@/lib/financeiro/packages.functions", () => ({
  listClientPackagesForService: () => Promise.resolve([]),
}));
vi.mock("@/lib/clientes/clients-quick-create", () => ({ findOrCreateClientByPhone: vi.fn() }));
vi.mock("@/lib/booking-admin.functions", () => ({ bookAppointmentAdmin: vi.fn() }));
vi.mock("@/lib/google/google-calendar.functions", () => ({ syncAppointmentToGoogle: vi.fn() }));
vi.mock("@/lib/sofia/sofia-sales-conversion.functions", () => ({
  notifyBookingForConversion: vi.fn(),
}));
vi.mock("@/lib/infra/push.functions", () => ({ notifyAppointmentFn: vi.fn() }));

const { QuickBookingDialog } = await import("@/components/agenda/quick-booking-dialog");

const pessoas = [
  { id: "p-1", name: "Ana" },
  { id: "p-2", name: "Bruno" },
];

function renderizar(profissionais: typeof pessoas, aoTrocar: (id: string) => void = () => {}) {
  render(
    <QuickBookingDialog
      fuso="America/Sao_Paulo"
      open
      onOpenChange={() => {}}
      shopId="loja-a"
      date="2099-01-10"
      professionalId="p-1"
      startTime="09:00"
      onCreated={() => {}}
      professionals={profissionais}
      onProfessionalChange={aoTrocar}
    />,
  );
}

// o Select do Radix mede o próprio gatilho; o jsdom não tem ResizeObserver
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);
// o Select do Radix usa estas APIs do navegador ao abrir a lista
Element.prototype.hasPointerCapture = () => false;
Element.prototype.scrollIntoView = () => {};
afterEach(cleanup);

describe("profissional no agendamento rápido", () => {
  it("o título mostra o dia por extenso (PH-07), em português", () => {
    renderizar(pessoas);
    const titulo = screen.getByText(/Novo agendamento/);
    expect(titulo.textContent).toMatch(
      /(segunda|terça|quarta|quinta|sexta)-feira, 10 de janeiro|sábado, 10 de janeiro|domingo, 10 de janeiro/,
    );
  });
  it("com mais de um, há um campo para escolher, com 44 px", () => {
    renderizar(pessoas);
    const campo = screen.getByLabelText("Profissional");

    expect(campo).toHaveTextContent("Ana");
    expect(campo).toHaveClass("min-h-11");
    // o horário continua sendo um campo, não só a grade
    expect(screen.getByLabelText("Horário")).toHaveValue("09:00");
  });

  it("escolher outro avisa a agenda, que troca a coluna do horário", async () => {
    const aoTrocar = vi.fn();
    renderizar(pessoas, aoTrocar);
    fireEvent.keyDown(screen.getByLabelText("Profissional"), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "Bruno" }));

    expect(aoTrocar).toHaveBeenCalledWith("p-2");
  });

  it("com um só, o campo não aparece", () => {
    renderizar(pessoas.slice(0, 1));

    expect(screen.queryByLabelText("Profissional")).toBeNull();
  });
});
