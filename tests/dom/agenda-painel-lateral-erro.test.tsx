import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Painel lateral da agenda (PLANO-BRIZU 2.3b): lista de espera e horários livres
// que não carregavam viravam "Lista vazia." e "Nenhum horário livre.".

const mocks = vi.hoisted(() => ({
  falharEspera: false,
  rejeitarEspera: false,
  falharLivres: false,
  limitarLivres: false,
  notaDeBarrada: "too_many_requests",
  leiturasEspera: 0,
  leiturasLivres: 0,
}));

// função estável (o efeito depende dela, como o useServerFn real)
const disponibilidade = vi.hoisted(() => () => {
  mocks.leiturasLivres += 1;
  if (mocks.limitarLivres) return Promise.resolve({ slots: [], notes: [mocks.notaDeBarrada] });
  return mocks.falharLivres
    ? Promise.reject(new Error("rede"))
    : Promise.resolve({ slots: [{ label: "10:00" }, { label: "10:30" }] });
});
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => disponibilidade }));
vi.mock("@/lib/availability.functions", () => ({ getPublicAvailability: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "gt", "order"]) q[m] = () => q;
      q.limit = () => {
        mocks.leiturasEspera += 1;
        // falha de rede: a promessa rejeita (não vem um objeto com error)
        if (mocks.rejeitarEspera) return Promise.reject(new Error("rede"));
        return Promise.resolve(
          mocks.falharEspera
            ? { data: null, error: { message: "falhou" } }
            : { data: [], error: null },
        );
      };
      return q;
    },
  },
}));

const { AgendaSidePanel } = await import("@/components/agenda/agenda-side-panel");

function renderizar() {
  render(
    <AgendaSidePanel
      fuso="America/Sao_Paulo"
      shopId="loja-a"
      date="2026-12-08"
      setDate={() => {}}
      appointments={[]}
    />,
  );
}

beforeEach(() => {
  mocks.falharEspera = false;
  mocks.rejeitarEspera = false;
  mocks.falharLivres = false;
  mocks.limitarLivres = false;
  mocks.leiturasEspera = 0;
  mocks.leiturasLivres = 0;
});
afterEach(cleanup);

describe("Painel lateral da agenda", () => {
  it("o dia tocado no calendário é o que vai para a agenda, mesmo num aparelho a leste de Londres", () => {
    const antes = process.env.TZ;
    process.env.TZ = "Asia/Tokyo";
    try {
      const setDate = vi.fn();
      const { container } = render(
        <AgendaSidePanel
          fuso="America/Sao_Paulo"
          shopId="loja-a"
          date="2026-12-08"
          setDate={setDate}
          appointments={[]}
        />,
      );
      const dia = [...container.querySelectorAll("button")].find(
        (b) => b.textContent?.trim() === "15",
      );
      fireEvent.click(dia!);
      expect(setDate).toHaveBeenCalledWith("2026-12-15");
    } finally {
      if (antes === undefined) delete process.env.TZ;
      else process.env.TZ = antes;
    }
  });

  it("o calendário abre no mês do dia escolhido, acompanha a troca e deixa folhear", () => {
    const setDate = vi.fn();
    const painel = (date: string) => (
      <AgendaSidePanel
        fuso="America/Sao_Paulo"
        shopId="loja-a"
        date={date}
        setDate={setDate}
        appointments={[]}
      />
    );
    const { container, rerender } = render(painel("2025-03-08"));
    const tocarDia15 = () =>
      fireEvent.click(
        [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === "15")!,
      );

    tocarDia15();
    expect(setDate).toHaveBeenLastCalledWith("2025-03-15");

    // a agenda muda o dia por fora do painel
    rerender(painel("2024-11-02"));
    tocarDia15();
    expect(setDate).toHaveBeenLastCalledWith("2024-11-15");

    fireEvent.click(screen.getByRole("button", { name: "Ir para o próximo mês" }));
    tocarDia15();
    expect(setDate).toHaveBeenLastCalledWith("2024-12-15");
  });

  it("lista de espera que falha: aviso com Tentar de novo, não 'Lista vazia.'", async () => {
    mocks.falharEspera = true;
    renderizar();
    expect(await screen.findByText("Não foi possível carregar a lista de espera.")).toBeTruthy();
    expect(screen.queryByText("Lista vazia.")).toBeNull();
    mocks.falharEspera = false;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    });
    expect(await screen.findByText("Lista vazia.")).toBeTruthy();
    expect(mocks.leiturasEspera).toBe(2);
  });

  it("lista de espera com falha de rede (promessa rejeitada): aviso, não 'Carregando…' eterno", async () => {
    mocks.rejeitarEspera = true;
    renderizar();
    expect(await screen.findByText("Não foi possível carregar a lista de espera.")).toBeTruthy();
    mocks.rejeitarEspera = false;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    });
    expect(await screen.findByText("Lista vazia.")).toBeTruthy();
  });

  it("sem loja: nada fica em 'Carregando…'", async () => {
    render(
      <AgendaSidePanel
        fuso="America/Sao_Paulo"
        shopId={undefined}
        date="2026-12-08"
        setDate={() => {}}
        appointments={[]}
      />,
    );
    expect(await screen.findByText("Lista vazia.")).toBeTruthy();
    expect(screen.getByText("Nenhum horário livre.")).toBeTruthy();
    expect(screen.queryByText("Carregando…")).toBeNull();
  });

  it("horários livres que falham: aviso com Tentar de novo, não 'Nenhum horário livre.'", async () => {
    mocks.falharLivres = true;
    renderizar();
    expect(await screen.findByText("Não foi possível consultar os horários livres.")).toBeTruthy();
    expect(screen.queryByText("Nenhum horário livre.")).toBeNull();
    mocks.falharLivres = false;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    });
    expect(await screen.findByText("10:00")).toBeTruthy();
    expect(mocks.leiturasLivres).toBe(2);
  });

  it("tudo bem: horários e lista vazia de verdade, sem aviso", async () => {
    renderizar();
    expect(await screen.findByText("10:30")).toBeTruthy();
    expect(await screen.findByText("Lista vazia.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each(["too_many_requests", "availability_dependency_error"])(
    "consulta barrada (%s): aviso de erro, não 'Nenhum horário livre.'",
    async (nota) => {
      mocks.notaDeBarrada = nota;
      mocks.limitarLivres = true;
      renderizar();
      const mensagem =
        nota === "too_many_requests"
          ? "Muitas consultas em pouco tempo. Aguarde alguns minutos."
          : "Não foi possível consultar os horários livres.";
      expect(await screen.findByText(mensagem)).toBeTruthy();
      expect(screen.queryByText("Nenhum horário livre.")).toBeNull();
    },
  );
});
