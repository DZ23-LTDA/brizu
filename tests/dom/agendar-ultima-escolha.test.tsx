import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import type { EnvioEmCurso } from "@/components/booking-wizard/BookingWizardSteps";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * /agendar: a última escolha de serviço prevalece. A consulta de profissionais é
 * respondida pelo teste, na ordem que o cenário pede.
 */
let slugDaRota = "loja";
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({
    options: opcoes,
    id: "/agendar/$shopSlug",
    useParams: () => ({ shopSlug: slugDaRota }),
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
const toast = { error: vi.fn(), dismiss: vi.fn() };
vi.mock("@/lib/aviso", () => ({ toast }));
const envios: EnvioEmCurso[] = [];
// a etapa de dados vira um dublê que só diz que começou a enviar
vi.mock("@/components/booking-wizard/StepClientInfo", () => ({
  StepClientInfo: ({ onEnvio }: { onEnvio?: () => EnvioEmCurso }) => (
    <button type="button" onClick={() => envios.push(onEnvio!())}>
      enviar
    </button>
  ),
}));

const SERVICOS = [
  { id: "sa", shop_id: "loja-1", name: "Corte", duration_minutes: 30, price: 40, category: null },
  { id: "sb", shop_id: "loja-1", name: "Barba", duration_minutes: 45, price: 55, category: null },
];
const LOJA = {
  id: "loja-1",
  slug: "loja",
  name: "Loja",
  phone: null,
  timezone: "America/Sao_Paulo",
};

type Resposta = { data: unknown; error: unknown };
let pendentes: Array<{ servico: string; responder: (r: Resposta) => void }> = [];
const tabela = (nome: string) => {
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "order", "abortSignal"]) q[m] = () => q;
  q.maybeSingle = () => Promise.resolve({ data: LOJA, error: null });
  q.then = (ok: (r: Resposta) => unknown) =>
    Promise.resolve({ data: nome === "public_services" ? SERVICOS : [], error: null }).then(ok);
  return q;
};
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: tabela,
    rpc: (nome: string, args: { _service_id?: string }) => {
      if (nome === "list_public_booking_prices") {
        return {
          range: () => ({ abortSignal: () => Promise.resolve({ data: [], error: null }) }),
        } as never;
      }
      if (nome === "dz23_shop_ready_for_booking") {
        return { abortSignal: () => Promise.resolve({ data: true, error: null }) };
      }
      const consulta = new Promise<Resposta>((responder) => {
        pendentes.push({ servico: args._service_id!, responder });
      });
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

const profissional = (servico: string) => ({
  data: [{ id: `p-${servico}`, name: `Profissional de ${servico}` }],
  error: null,
});
const falha = { data: null, error: new Error("fora do ar") };
const responder = async (indice: number, resposta: Resposta) => {
  await act(async () => pendentes[indice].responder(resposta));
};
const tocar = async (nome: string) => {
  // a etapa de dados chega por importação sob demanda: espera o botão aparecer
  const botao = await screen.findByRole("button", { name: new RegExp(nome) });
  await act(async () => {
    fireEvent.click(botao);
  });
};
const rascunho = () => JSON.parse(window.sessionStorage.getItem("bookingDraft") ?? "null");
const abrir = async () => {
  const tela = render(<Tela />);
  await screen.findByText("Escolha o serviço");
  return tela;
};

describe("/agendar: a última escolha de serviço prevalece", () => {
  beforeEach(() => {
    slugDaRota = "loja";
    pendentes = [];
    envios.length = 0;
    toast.error.mockClear();
    window.sessionStorage.clear();
  });
  afterEach(cleanup);

  it("A depois B, a resposta de A chega por último: fica B", async () => {
    await abrir();
    await tocar("Corte");
    await tocar("Barba"); // a espera de A não impede escolher B
    await responder(1, profissional("sb"));
    expect(screen.getByText("Escolha a data")).toBeTruthy();
    await responder(0, profissional("sa"));
    expect(screen.getByText("Escolha a data")).toBeTruthy();
    expect(rascunho()).toMatchObject({
      serviceId: "sb",
      professionalId: "p-sb",
      price: 55,
      duration: 45,
    });
  });

  it("ordem normal (A responde antes de B ser tocado) continua valendo", async () => {
    await abrir();
    await tocar("Corte");
    await responder(0, profissional("sa"));
    expect(rascunho()).toMatchObject({ serviceId: "sa", professionalId: "p-sa" });
  });

  it("erro atrasado de A não aparece nem mexe em B", async () => {
    await abrir();
    await tocar("Corte");
    await tocar("Barba");
    await responder(1, profissional("sb"));
    await responder(0, falha);
    expect(toast.error).not.toHaveBeenCalled();
    expect(rascunho()).toMatchObject({ serviceId: "sb" });
  });

  it("erro da escolha atual aparece, com 'Tentar de novo' que repete a consulta", async () => {
    await abrir();
    await tocar("Corte");
    await responder(0, falha);
    expect(screen.getByText("Escolha o serviço")).toBeTruthy();
    const opcoes = toast.error.mock.calls[0][1] as {
      action: { label: string; onClick: () => void };
    };
    expect(opcoes.action.label).toBe("Tentar de novo");
    await act(async () => opcoes.action.onClick());
    await responder(1, profissional("sa"));
    expect(rascunho()).toMatchObject({ serviceId: "sa" });
  });

  it("toque duplo no mesmo serviço aplica uma vez só", async () => {
    await abrir();
    await tocar("Corte");
    await tocar("Corte");
    await responder(1, profissional("sa"));
    const escrito = window.sessionStorage.getItem("bookingDraft");
    await responder(0, { data: [{ id: "velho", name: "Antigo" }], error: null });
    expect(window.sessionStorage.getItem("bookingDraft")).toBe(escrito);
  });

  it("resposta que chega depois de trocar de loja não grava nada", async () => {
    const tela = await abrir();
    await tocar("Corte");
    slugDaRota = "outra";
    await act(async () => tela.rerender(<Tela />));
    await responder(0, profissional("sa"));
    expect(rascunho()).toBeNull();
  });

  it.each(["trocar de loja", "sair da tela"])(
    "'Tentar de novo' de um aviso antigo não revive nada depois de %s",
    async (saida) => {
      const tela = await abrir();
      await tocar("Corte");
      await responder(0, falha);
      const opcoes = toast.error.mock.calls[0][1] as { action: { onClick: () => void } };
      if (saida === "trocar de loja") {
        slugDaRota = "outra";
        await act(async () => tela.rerender(<Tela />));
      } else tela.unmount();
      expect(toast.dismiss).toHaveBeenLastCalledWith("erro-ao-escolher-servico");
      await act(async () => opcoes.action.onClick());
      expect(pendentes).toHaveLength(1);
      expect(rascunho()).toBeNull();
    },
  );

  const abrirNaEtapaDeDados = async () => {
    window.sessionStorage.setItem(
      "bookingDraft",
      JSON.stringify({
        shopId: "loja-1",
        shopSlug: "loja",
        serviceId: "sa",
        professionalId: "p-sa",
        date: "2099-01-05",
        time: "2099-01-05T13:00:00.000Z",
        duration: 30,
      }),
    );
    render(<Tela />);
    await vi.waitFor(() => expect(pendentes).toHaveLength(1));
    await responder(0, profissional("sa"));
    return screen.findByRole("button", { name: /voltar/i });
  };

  it("com um envio em curso, o Voltar fica indisponível até o mais novo terminar", async () => {
    const voltar = await abrirNaEtapaDeDados();
    expect(voltar).toHaveProperty("disabled", false);
    await tocar("enviar");
    await tocar("enviar");
    expect(voltar).toHaveProperty("disabled", true);
    await act(async () => envios[0].terminar()); // o antigo não solta o novo
    expect(voltar).toHaveProperty("disabled", true);
    await act(async () => envios[1].terminar());
    expect(voltar).toHaveProperty("disabled", false);
  });

  it("envio sem resposta não prende a pessoa: o Voltar volta depois do prazo", async () => {
    const voltar = await abrirNaEtapaDeDados();
    // o botão é achado antes do relógio falso: a etapa de dados chega por importação
    const enviar = await screen.findByRole("button", { name: /enviar/ });
    vi.useFakeTimers();
    try {
      await act(async () => {
        fireEvent.click(enviar);
      });
      expect(voltar).toHaveProperty("disabled", true);
      await act(async () => vi.advanceTimersByTime(30_000));
      expect(voltar).toHaveProperty("disabled", false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("pagamento pendente de um envio atrasado fica na tela até a pessoa dispensar", async () => {
    await abrirNaEtapaDeDados();
    await tocar("enviar");
    const url = "/agendamento/pagamento?status=pendente&p=abc";
    await act(async () =>
      envios[0].confirmadoForaDaTela({ texto: "Falta o pagamento de Corte.", url }),
    );
    expect(screen.getByText("Falta o pagamento de Corte.")).toBeTruthy();
    cleanup();
    pendentes = [];
    render(<Tela />);
    expect(await screen.findByText("Falta o pagamento de Corte.")).toBeTruthy();
    await tocar("Dispensar");
    expect(screen.queryByText("Falta o pagamento de Corte.")).toBeNull();
    expect(window.sessionStorage.getItem("pagamentoPendente:loja")).toBeNull();
  });

  it("pagamento que chega depois de a tela ser reaberta aparece sem trocar de etapa", async () => {
    await abrirNaEtapaDeDados();
    await tocar("enviar");
    cleanup();
    pendentes = [];
    render(<Tela />);
    // a tela reaberta carrega e retoma o rascunho antes de a resposta antiga chegar
    await vi.waitFor(() => expect(pendentes).toHaveLength(1));
    await responder(0, profissional("sa"));
    expect(await screen.findByRole("button", { name: /voltar/i })).toBeTruthy();
    const url = "/agendamento/pagamento?status=pendente&p=abc";
    await act(async () =>
      envios[0].confirmadoForaDaTela({ texto: "Falta o pagamento atrasado.", url }),
    );
    expect(await screen.findByText("Falta o pagamento atrasado.")).toBeTruthy();
  });

  it("envio sem rascunho desta loja não apaga o rascunho de outra", async () => {
    await abrirNaEtapaDeDados();
    const outra = JSON.stringify({ shopId: "loja-2", shopSlug: "outra", serviceId: "x" });
    window.sessionStorage.setItem("bookingDraft", outra);
    await tocar("enviar");
    envios[0].confirmadoForaDaTela();
    expect(window.sessionStorage.getItem("bookingDraft")).toBe(outra);
  });

  it("sucesso atrasado limpa só o rascunho que foi enviado", async () => {
    await abrirNaEtapaDeDados();
    await tocar("enviar");
    const enviado = rascunho();
    // a pessoa montou outra tentativa: mesmo serviço e horário, outro profissional
    window.sessionStorage.setItem(
      "bookingDraft",
      JSON.stringify({ ...enviado, professionalId: "outro" }),
    );
    envios[0].confirmadoForaDaTela();
    expect(rascunho()).toMatchObject({ professionalId: "outro" });
    // outro envio com o mesmo conteúdo também não é o primeiro
    window.sessionStorage.setItem("bookingDraft", JSON.stringify(enviado));
    await tocar("enviar");
    envios[0].confirmadoForaDaTela();
    expect(rascunho()).not.toBeNull();
    envios[1].confirmadoForaDaTela();
    expect(rascunho()).toBeNull();
  });

  it("recarregar a página mantém B", async () => {
    await abrir();
    await tocar("Corte");
    await tocar("Barba");
    await responder(1, profissional("sb"));
    await responder(0, profissional("sa"));
    cleanup();
    pendentes = [];
    render(<Tela />);
    await vi.waitFor(() => expect(pendentes).toHaveLength(1));
    expect(pendentes[0].servico).toBe("sb");
    await responder(0, profissional("sb"));
    expect(await screen.findByText("Escolha a data")).toBeTruthy();
    expect(rascunho()).toMatchObject({ serviceId: "sb" });
  });
});
