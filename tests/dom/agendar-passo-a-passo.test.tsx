// @vitest-environment jsdom
// A rota montada, do serviço à tela de agendamento feito: o rótulo do cabeçalho em
// cada passo, e a tela de feito ("Agendamento confirmado/solicitado") só depois da resposta de sucesso. Um
// teste da função sozinha não pega o erro de o formulário de dados (etapa interna
// 6) se apresentar como confirmação.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BookingConfirmationData } from "@/components/booking-wizard/BookingConfirmation";
import type { Slot } from "@/lib/slots";

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({
    options: opcoes,
    id: "/agendar/$shopSlug",
    useParams: () => ({ shopSlug: "loja" }),
    useLoaderData: () => ({ diasFechados: [], diasFechadosIncertos: false }),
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
vi.mock("@/lib/aviso", () => ({ toast: { error: vi.fn(), dismiss: vi.fn() } }));

const inicio = new Date(Date.now() + 3 * 86_400_000);
const horario: Slot = {
  start: inicio,
  end: new Date(inicio.getTime() + 1_800_000),
  iso: inicio.toISOString(),
  label: "10:00",
};
// o horário vira dublê: o que se mede aqui é o rótulo de cada passo
vi.mock("@/components/booking-wizard/BookingWizardSteps", async (original) => ({
  ...(await original<object>()),
  StepTime: ({ onPick }: { onPick: (s: Slot) => void }) => (
    <button type="button" onClick={() => onPick(horario)}>
      escolher 10:00
    </button>
  ),
}));
// o dublê da etapa de dados só conclui quando o teste manda: é a resposta de sucesso
let concluir: (c: BookingConfirmationData) => void = () => {};
vi.mock("@/components/booking-wizard/StepClientInfo", () => ({
  StepClientInfo: ({ onBooked }: { onBooked: (c: BookingConfirmationData) => void }) => {
    concluir = onBooked;
    return <p>formulário de dados</p>;
  },
}));

const SERVICOS = [
  { id: "sa", shop_id: "loja-1", name: "Corte", duration_minutes: 30, price: 40, category: null },
];
const LOJA = {
  id: "loja-1",
  slug: "loja",
  name: "Loja",
  phone: null,
  timezone: "America/Sao_Paulo",
};
const PROFISSIONAIS = [
  { id: "p1", name: "Ana" },
  { id: "p2", name: "Bia" },
];
let daLoja = PROFISSIONAIS;
const tabela = (nome: string) => {
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "order", "abortSignal"]) q[m] = () => q;
  q.maybeSingle = () => Promise.resolve({ data: LOJA, error: null });
  q.then = (ok: (r: unknown) => unknown) =>
    Promise.resolve({ data: nome === "public_services" ? SERVICOS : [], error: null }).then(ok);
  return q;
};
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: tabela,
    rpc: (nome: string) => {
      if (nome === "list_public_booking_prices") {
        return {
          range: () => ({ abortSignal: () => Promise.resolve({ data: [], error: null }) }),
        } as never;
      }
      const r = Promise.resolve({
        data: nome === "dz23_shop_ready_for_booking" ? true : daLoja,
        error: null,
      });
      return Object.assign(r, { abortSignal: () => r });
    },
    auth: {
      getSession: () => Promise.resolve({ data: { session: null } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } }),
    },
  },
}));

const { Route } = await import("@/routes/agendar.$shopSlug");
const Tela = Route.options.component as () => ReactNode;

const tocar = async (nome: RegExp) => {
  const botao = await screen.findByRole("button", { name: nome });
  await act(async () => {
    fireEvent.click(botao);
  });
};
const rotulo = () => screen.queryByText(/^Passo \d de \d$/)?.textContent ?? null;
// partes da barra ao lado do rótulo: [preenchidas, total]
const barra = () => {
  const partes = [...screen.getByText(/^Passo \d de \d$/).querySelectorAll("span")];
  return [partes.filter((p) => p.className.includes("bg-primary")).length, partes.length];
};
const naoConfirmado = () =>
  expect(screen.queryByText(/agendamento (confirmado|solicitado)/i)).toBeNull();

describe("/agendar montado: o rótulo de cada passo", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    daLoja = PROFISSIONAIS;
  });
  afterEach(cleanup);

  const atePassoQuatro = async () => {
    render(<Tela />);
    await screen.findByText("Escolha o serviço");
    await tocar(/Corte/);
    await tocar(/Ana/);
    await screen.findByText("Escolha a data");
    const dia = screen
      .getAllByRole("button")
      .find((b) => !b.hasAttribute("disabled") && /min-w-\[64px\]/.test(b.className))!;
    await act(async () => {
      fireEvent.click(dia);
    });
    await tocar(/escolher 10:00/);
    await screen.findByText("formulário de dados");
  };

  it("com um profissional só a etapa é pulada e a contagem vira 'de 3'", async () => {
    daLoja = [PROFISSIONAIS[0]!];
    render(<Tela />);
    await screen.findByText("Escolha o serviço");
    // antes de escolher o serviço não se sabe quantos o fazem
    expect(rotulo()).toBe("Passo 1 de 4");
    await tocar(/Corte/);
    await screen.findByText("Escolha a data");
    expect(rotulo()).toBe("Passo 2 de 3");
    expect(barra()).toEqual([2, 3]);
    const dia = screen
      .getAllByRole("button")
      .find((b) => !b.hasAttribute("disabled") && /min-w-\[64px\]/.test(b.className))!;
    await act(async () => {
      fireEvent.click(dia);
    });
    await tocar(/escolher 10:00/);
    await screen.findByText("formulário de dados");
    expect(rotulo()).toBe("Passo 3 de 3");
    // reaberto pelo rascunho, a contagem continua a mesma
    cleanup();
    render(<Tela />);
    await screen.findByText("formulário de dados");
    expect(rotulo()).toBe("Passo 3 de 3");
    await tocar(/^Voltar$/);
    expect(rotulo()).toBe("Passo 2 de 3");
  });

  it("o 'Voltar' vem antes do resumo, e o resumo fica junto do título da etapa", async () => {
    daLoja = [PROFISSIONAIS[0]!];
    render(<Tela />);
    await screen.findByText("Escolha o serviço");
    // no primeiro passo não há para onde voltar
    expect(screen.queryByRole("button", { name: /^Voltar$/ })).toBeNull();
    await tocar(/Corte/);
    const titulo = await screen.findByText("Escolha a data");
    const voltar = screen.getByRole("button", { name: /^Voltar$/ });
    const resumo = screen.getByRole("region", { name: "Resumo do agendamento" });
    const vemAntes = (a: Element, b: Element) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(vemAntes(voltar, resumo)).toBe(true);
    expect(vemAntes(resumo, titulo)).toBe(true);
  });

  it("Trocar horário: volta à data e horário mantendo serviço, profissional e dia", async () => {
    await atePassoQuatro();
    await tocar(/^Trocar horário$/);
    expect(rotulo()).toBe("Passo 3 de 4");
    await screen.findByRole("button", { name: /escolher 10:00/ });
    expect(screen.queryByRole("button", { name: "Trocar horário" })).toBeNull();
    const rascunho = JSON.parse(window.sessionStorage.getItem("bookingDraft")!);
    expect(rascunho).toMatchObject({ serviceId: "sa", professionalId: "p1", time: null });
    expect(rascunho.date).not.toBeNull();
  });

  it("com 'sem preferência', trocar o horário solta também o profissional no rascunho", async () => {
    render(<Tela />);
    await screen.findByText("Escolha o serviço");
    await tocar(/Corte/);
    await tocar(/Sem preferência/);
    await screen.findByText("Escolha a data");
    const dia = screen
      .getAllByRole("button")
      .find((b) => !b.hasAttribute("disabled") && /min-w-\[64px\]/.test(b.className))!;
    await act(async () => {
      fireEvent.click(dia);
    });
    await tocar(/escolher 10:00/);
    await tocar(/^Trocar horário$/);
    const rascunho = JSON.parse(window.sessionStorage.getItem("bookingDraft")!);
    expect(rascunho).toMatchObject({ professionalId: null, semPreferencia: true, time: null });
  });

  it("Trocar serviço: volta ao passo 1; Trocar data limpa o dia", async () => {
    await atePassoQuatro();
    await tocar(/^Trocar data$/);
    expect(rotulo()).toBe("Passo 3 de 4");
    expect(screen.queryByRole("button", { name: /escolher 10:00/ })).toBeNull();
    await tocar(/^Trocar serviço$/);
    expect(rotulo()).toBe("Passo 1 de 4");
    expect(screen.queryByRole("button", { name: /^Trocar/ })).toBeNull();
  });

  it("Voltar dos dados leva à data e horário e descarta o horário do rascunho", async () => {
    await atePassoQuatro();
    await tocar(/^Voltar$/);
    expect(rotulo()).toBe("Passo 3 de 4");
    await screen.findByRole("button", { name: /escolher 10:00/ });
    const rascunho = JSON.parse(window.sessionStorage.getItem("bookingDraft")!);
    expect(rascunho).toMatchObject({ serviceId: "sa", professionalId: "p1", time: null });
    expect(rascunho.date).not.toBeNull();
  });

  it("rascunho salvo com o horário escolhido reabre direto nos dados", async () => {
    await atePassoQuatro();
    cleanup();
    render(<Tela />);
    await screen.findByText("formulário de dados");
    expect(rotulo()).toBe("Passo 4 de 4");
  });

  it("conta 1 a 4 e só diz 'Agendamento confirmado' depois do sucesso", async () => {
    render(<Tela />);
    await screen.findByText("Escolha o serviço");
    expect(rotulo()).toBe("Passo 1 de 4");
    naoConfirmado();

    await tocar(/Corte/);
    await screen.findByText("Escolha o profissional");
    expect(rotulo()).toBe("Passo 2 de 4");
    naoConfirmado();

    await tocar(/Ana/);
    await screen.findByText("Escolha a data");
    expect(rotulo()).toBe("Passo 3 de 4");

    // o primeiro dia aberto oferecido
    const dia = screen
      .getAllByRole("button")
      .find((b) => !b.hasAttribute("disabled") && /min-w-\[64px\]/.test(b.className))!;
    await act(async () => {
      fireEvent.click(dia);
    });
    expect(rotulo()).toBe("Passo 3 de 4");
    naoConfirmado();

    // escolhido o horário, vai direto aos dados: não há tela de resumo no meio
    await tocar(/escolher 10:00/);
    await screen.findByText("formulário de dados");
    expect(rotulo()).toBe("Passo 4 de 4");
    naoConfirmado();

    await act(async () =>
      concluir({
        when: "amanhã",
        serviceName: "Corte",
        profName: "Ana",
        precoEmTexto: "R$ 40,00",
        agendamento: { id: "a1", inicio: horario.iso, fim: horario.end.toISOString() },
      }),
    );
    expect(
      screen.getByRole("heading", { name: /agendamento (confirmado|solicitado)/i }),
    ).toBeTruthy();
    expect(rotulo()).toBeNull();
  });
});
