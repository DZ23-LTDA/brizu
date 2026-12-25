import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

/**
 * /agendar até a tela final: calendário com o endereço e o fuso da loja, e
 * "Voltar ao WhatsApp" só para quem chegou de lá.
 */
let loja: Record<string, unknown> = {};
// o telefone vem do perfil lido no servidor; o da lista pública é sempre nulo
let telefone = "";
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({
    options: opcoes,
    id: "/agendar/$shopSlug",
    useParams: () => ({ shopSlug: "loja" }),
    useLoaderData: () => ({
      nome: "Loja",
      telefone,
      diasFechados: [],
      diasFechadosIncertos: false,
      catalogo: {
        shop: loja,
        services: [{ id: "s1", name: "Corte", duration_minutes: 30, price: 40, category: null }],
        profissionais: { s1: [{ id: "p1", name: "Mateo" }] },
        precos: [],
      },
    }),
  }),
  useRouter: () => ({ invalidate: vi.fn() }),
  Link: ({ children }: { children: ReactNode }) => <a href="#x">{children}</a>,
}));
vi.mock("@/components/vitrine/vitrine-isolada", () => ({
  VitrineCabecalho: () => <header>cabeçalho</header>,
  VitrineRodape: () => <footer>rodapé</footer>,
}));
vi.mock("@/lib/agenda/expediente/dias-fechados.functions", () => ({
  buscarEstadoDiasFechados: vi.fn(),
}));
vi.mock("@/lib/loja/barber-catalog.server", () => ({ getBarberCatalogProfile: vi.fn() }));
// a etapa de dados vira um dublê que conclui o agendamento
vi.mock("@/components/booking-wizard/StepClientInfo", () => ({
  StepClientInfo: ({ onBooked }: { onBooked: (c: object) => void }) => (
    <button
      type="button"
      onClick={() =>
        onBooked({
          when: "05/01/2099 às 09:00",
          serviceName: "Corte",
          profName: "Mateo",
          precoEmTexto: "R$ 40,00",
          paymentMethod: "LOCAL",
          paymentStatus: "PENDING",
          agendamento: {
            id: "ag-1",
            inicio: "2099-01-05T13:00:00.000Z",
            fim: "2099-01-05T13:30:00.000Z",
          },
        })
      }
    >
      concluir
    </button>
  ),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({}),
    rpc: () => {
      const consulta = Promise.resolve({ data: [{ id: "p1", name: "Mateo" }], error: null });
      return Object.assign(consulta, { abortSignal: () => consulta });
    },
    auth: {
      getSession: () => Promise.resolve({ data: { session: null } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } }),
    },
  },
}));

const { Route } = await import("@/routes/agendar.$shopSlug");
const Tela = Route.options.component as () => ReactNode;

const agendar = async (busca: string, antesDeConcluir?: () => void) => {
  window.history.replaceState(null, "", `/agendar/loja${busca}`);
  window.sessionStorage.setItem(
    "bookingDraft",
    JSON.stringify({
      shopId: "loja-1",
      shopSlug: "loja",
      serviceId: "s1",
      professionalId: "p1",
      date: "2099-01-05",
      time: "2099-01-05T13:00:00.000Z",
      duration: 30,
    }),
  );
  render(<Tela />);
  const concluir = await screen.findByRole("button", { name: "concluir" });
  antesDeConcluir?.();
  await act(async () => {
    fireEvent.click(concluir);
  });
};

describe("/agendar: tela final", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    telefone = "(61) 99999-0000";
    loja = {
      id: "loja-1",
      slug: "loja",
      name: "Loja",
      phone: null,
      address: "Rua das Flores, 10",
      city: "Brasília",
      state: "DF",
      timezone: "America/Manaus",
    };
  });
  afterEach(cleanup);

  it("quem veio pelo WhatsApp volta à conversa da loja, sem texto pronto", async () => {
    await agendar("?via=whatsapp");
    expect(screen.getByRole("link", { name: "Voltar ao WhatsApp" }).getAttribute("href")).toBe(
      "https://wa.me/5561999990000",
    );
  });

  it("o calendário leva o endereço e o fuso da loja", async () => {
    await agendar("");
    const google = new URL(
      screen.getByRole("link", { name: "Google Agenda" }).getAttribute("href")!,
    );
    expect(google.searchParams.get("location")).toBe("Rua das Flores, 10, Brasília, DF");
    expect(google.searchParams.get("ctz")).toBe("America/Manaus");
    expect(screen.queryByRole("link", { name: "Voltar ao WhatsApp" })).toBeNull();
  });

  it("loja sem celular: quem veio do WhatsApp não vê um botão quebrado", async () => {
    telefone = "(61) 3333-0000";
    await agendar("?via=whatsapp");
    expect(screen.queryByRole("link", { name: "Voltar ao WhatsApp" })).toBeNull();
  });

  it("cliente de São Paulo numa loja de Manaus: vê os dois horários no resumo e na tela final", async () => {
    const aparelho = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({
      timeZone: "America/Sao_Paulo",
    } as Intl.ResolvedDateTimeFormatOptions);
    try {
      await agendar("", () =>
        expect(screen.getByText("09:00 (10:00 no seu aparelho)")).toBeTruthy(),
      );
      expect(await screen.findByText("05/01/2099 às 09:00, horário de Manaus")).toBeTruthy();
      expect(screen.getByText("No seu aparelho").nextElementSibling?.textContent).toBe("10:00");
    } finally {
      aparelho.mockRestore();
    }
  });
});
