import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { forwardRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Professional, Shop } from "@/integrations/supabase/types-helpers";
import type { ServicoComValor } from "@/lib/agenda/precos-publicos";

const mocks = vi.hoisted(() => ({
  fetchAvailability: vi.fn(async () => ({ slots: [] })),
  toastError: vi.fn(),
}));

vi.mock("@tanstack/react-start", async (original) => ({
  ...(await original<typeof import("@tanstack/react-start")>()),
  useServerFn: () => mocks.fetchAvailability,
}));
vi.mock("@/lib/availability.functions", () => ({ getPublicAvailability: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: null } }) } },
}));
vi.mock("@/lib/aviso", () => ({
  toast: Object.assign(vi.fn(), { error: mocks.toastError, message: vi.fn(), success: vi.fn() }),
}));
// o widget "não sou robô" fica desligado aqui (sem servidor)
vi.mock("@/components/turnstile-widget", () => ({
  TurnstileWidget: forwardRef(function TurnstileFalso() {
    return null;
  }),
}));
vi.mock("@/lib/financeiro/pagamento-agendamento", async (original) => ({
  ...(await original<typeof import("@/lib/financeiro/pagamento-agendamento")>()),
  previsaoDaCobranca: vi.fn(async () => ({ cobraOnline: false, valorCentavos: 0, meios: [] })),
}));

vi.mock("@/lib/loja/politica-publica.functions", () => ({
  lerPoliticaPublica: () => Promise.resolve({ politica: null }),
}));

const { StepTime } = await import("@/components/booking-wizard/BookingWizardSteps");
const { StepClientInfo } = await import("@/components/booking-wizard/StepClientInfo");

const shop = {
  id: "shop-1",
  name: "Loja QA",
  slug: "loja-qa",
  timezone: "America/Sao_Paulo",
} as Shop;
const service = {
  id: "service-1",
  shop_id: "shop-1",
  name: "Corte",
  price: 50,
  precoEmTexto: "R$ 50,00",
  duration_minutes: 30,
} as ServicoComValor;
const professional = { id: "prof-1", name: "Profissional QA" } as Professional;
const slot = {
  start: new Date("2026-12-20T13:00:00Z"),
  end: new Date("2026-12-20T13:30:00Z"),
  iso: "2026-12-20T13:00:00Z",
  label: "10:00",
};

function respostaDoServidor(status: number, corpo: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(corpo), { status })),
  );
}

function montarDados(props: Partial<Parameters<typeof StepClientInfo>[0]> = {}) {
  const onBooked = vi.fn();
  const onHorarioOcupado = vi.fn();
  render(
    <StepClientInfo
      shop={shop}
      service={service}
      professional={professional}
      slot={slot}
      authedUser={null}
      onBooked={onBooked}
      onHorarioOcupado={onHorarioOcupado}
      {...props}
    />,
  );
  return { onBooked, onHorarioOcupado };
}

async function preencherEEnviar() {
  fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Ana Teste" } });
  fireEvent.change(screen.getByLabelText("Telefone"), { target: { value: "11988887777" } });
  const enviar = await screen.findByRole("button", { name: /finalizar agendamento/i });
  await waitFor(() => expect(enviar).not.toBeDisabled());
  fireEvent.click(enviar);
}

beforeEach(() => {
  mocks.toastError.mockReset();
  sessionStorage.clear();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("F16: horário ocupado ao confirmar o agendamento público", () => {
  it("BOOKING_CONFLICT: volta para a escolha do horário com os dados digitados, sem toast", async () => {
    respostaDoServidor(409, { ok: false, code: "BOOKING_CONFLICT" });
    const { onBooked, onHorarioOcupado } = montarDados();
    await preencherEEnviar();
    await waitFor(() => expect(onHorarioOcupado).toHaveBeenCalledTimes(1));
    expect(onHorarioOcupado).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Ana Teste", phone: expect.stringMatching(/98888.?7777/) }),
    );
    expect(onBooked).not.toHaveBeenCalled();
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("409 sem corpo legível continua tratado como horário ocupado", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("<html>erro</html>", { status: 409 })),
    );
    const { onHorarioOcupado } = montarDados();
    await preencherEEnviar();
    await waitFor(() => expect(onHorarioOcupado).toHaveBeenCalledTimes(1));
  });

  it("409 com código novo, que o cliente não conhece, também volta para o horário", async () => {
    respostaDoServidor(409, { ok: false, code: "SLOT_UNAVAILABLE" });
    const { onHorarioOcupado } = montarDados();
    await preencherEEnviar();
    await waitFor(() => expect(onHorarioOcupado).toHaveBeenCalledTimes(1));
  });

  it("outro 409 (chave de idempotência reaproveitada) não finge que o horário foi ocupado", async () => {
    respostaDoServidor(409, { ok: false, code: "IDEMPOTENCY_CONFLICT" });
    const { onHorarioOcupado, onBooked } = montarDados();
    await preencherEEnviar();
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalled());
    expect(onHorarioOcupado).not.toHaveBeenCalled();
    expect(onBooked).not.toHaveBeenCalled();
  });

  it("a loja mudou o serviço ou o profissional: manda atualizar, porque repetir não resolve (F1)", async () => {
    respostaDoServidor(400, { ok: false, code: "OFFER_CHANGED" });
    const { onHorarioOcupado, onBooked } = montarDados();
    await preencherEEnviar();
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        expect.stringMatching(/mudou enquanto você agendava\. Atualize a página/),
      ),
    );
    expect(onHorarioOcupado).not.toHaveBeenCalled();
    expect(onBooked).not.toHaveBeenCalled();
  });

  it("ao voltar para os dados, o que foi digitado reaparece preenchido", () => {
    montarDados({ dadosIniciais: { name: "Ana Teste", phone: "(11) 98888-7777" } });
    expect(screen.getByLabelText("Nome")).toHaveValue("Ana Teste");
    expect(screen.getByLabelText("Telefone")).toHaveValue("(11) 98888-7777");
  });
});

describe("F16: aviso na etapa de horário", () => {
  const props = {
    service,
    professional,
    professionals: [professional],
    date: new Date("2026-12-20T12:00:00-03:00"),
    onPick: vi.fn(),
  };

  it("mostra o aviso fixo e põe o foco nele quando voltou por horário ocupado", async () => {
    render(<StepTime tz="America/Sao_Paulo" {...props} horarioOcupado />);
    const aviso = screen.getByTestId("aviso-horario-ocupado");
    // o foco faz o leitor de tela ler o aviso; role="alert" junto repetia o anúncio
    expect(aviso).not.toHaveAttribute("role", "alert");
    expect(aviso).toHaveAttribute("tabindex", "-1");
    expect(aviso).toHaveTextContent(/deixou de estar livre/i);
    expect(aviso).toHaveTextContent(/nada foi agendado/i);
    // o botão de enviar sumiu: o foco vai para o aviso
    expect(document.activeElement).toBe(aviso);
    await waitFor(() => expect(mocks.fetchAvailability).toHaveBeenCalled());
  });

  it("sem conflito, não há aviso", () => {
    render(<StepTime tz="America/Sao_Paulo" {...props} />);
    expect(screen.queryByTestId("aviso-horario-ocupado")).toBeNull();
  });
});
