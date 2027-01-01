import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { hojeDaPlataforma } from "@/lib/loja/tem-horario-pagina";
import { somarDias } from "@/lib/shop-clock";

/**
 * /agendar aberto pelo link "Agendar de novo" (?servico=&profissional=): só
 * preenche com o que a loja oferece hoje, para na data, vence o rascunho antigo
 * e não faz consulta a mais quando o HTML já trouxe os profissionais.
 */
let dadosDaRota: Record<string, unknown> = {};
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({
    options: opcoes,
    id: "/agendar/$shopSlug",
    useParams: () => ({ shopSlug: "loja" }),
    useLoaderData: () => dadosDaRota,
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
vi.mock("@/lib/availability.functions", () => ({
  getPublicAvailability: vi.fn(async () => ({
    slots: [],
    notes: ["fully_booked"],
    estado: "sem_horarios" as const,
  })),
}));
vi.mock("@tanstack/react-start", async (original) => ({
  ...(await original<typeof import("@tanstack/react-start")>()),
  useServerFn: <T,>(fn: T) => fn,
}));

const abrirRetorno = vi.fn(async (_entrada: unknown): Promise<string | null> => null);
vi.mock("@/lib/loja/abrir-retorno.functions", () => ({ abrirRetorno }));

const PROFISSIONAIS = [
  { id: "p1", name: "Mateo" },
  { id: "p2", name: "Bia" },
];
const rpc = vi.fn((_nome: string, _args?: unknown) => {
  const consulta = Promise.resolve({ data: PROFISSIONAIS, error: null });
  return Object.assign(consulta, { abortSignal: () => consulta });
});
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "in", "order", "abortSignal"]) q[m] = () => q;
      q.maybeSingle = () => Promise.resolve({ data: null, error: null });
      return q;
    },
    rpc,
    auth: {
      getSession: () => Promise.resolve({ data: { session: null } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } }),
    },
  },
}));

const { Route } = await import("@/routes/agendar.$shopSlug");
const Tela = Route.options.component as () => ReactNode;

const CATALOGO = {
  shop: { id: "loja-1", slug: "loja", name: "Loja", phone: null, timezone: "America/Sao_Paulo" },
  services: [
    { id: "s1", name: "Corte", duration_minutes: 30, price: 40, category: null },
    { id: "s2", name: "Barba", duration_minutes: 45, price: 55, category: null },
  ],
  profissionais: { s1: PROFISSIONAIS } as Record<string, typeof PROFISSIONAIS>,
  precos: [],
};

const rascunho = () => JSON.parse(window.sessionStorage.getItem("bookingDraft") ?? "null");
const guardar = (dados: object) =>
  window.sessionStorage.setItem(
    "bookingDraft",
    JSON.stringify({ shopId: "loja-1", shopSlug: "loja", ...dados }),
  );
const abrir = async (busca: string) => {
  window.history.replaceState(null, "", `/agendar/loja${busca}`);
  const tela = render(<Tela />);
  await act(async () => new Promise((ok) => setTimeout(ok, 0)));
  return tela;
};
const nomeDaTela = () =>
  ["Escolha o serviço", "Escolha o profissional", "Escolha a data"].find((t) =>
    screen.queryByText(t),
  );

describe("/agendar pelo link de agendar de novo", () => {
  beforeEach(() => {
    dadosDaRota = { diasFechados: [], diasFechadosIncertos: false, catalogo: CATALOGO };
    window.sessionStorage.clear();
    rpc.mockClear();
    abrirRetorno.mockReset().mockResolvedValue(null);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  describe("convite de retorno (?retorno=)", () => {
    const CODIGO = "0123456789abcdef0123456789abcdef";

    it("o código vira o serviço, e a pessoa escolhe com quem", async () => {
      abrirRetorno.mockResolvedValue("s1");
      guardar({ serviceId: "s2", professionalId: "p1" });
      await abrir(`?retorno=${CODIGO}&via=whatsapp`);
      expect(abrirRetorno).toHaveBeenCalledWith({ data: { slug: "loja", codigo: CODIGO } });
      expect(nomeDaTela()).toBe("Escolha o profissional");
      expect(rascunho()).toMatchObject({ serviceId: "s1", professionalId: null });
    });

    it("um só profissional faz o serviço: para na data", async () => {
      abrirRetorno.mockResolvedValue("s1");
      dadosDaRota = {
        ...dadosDaRota,
        catalogo: { ...CATALOGO, profissionais: { s1: PROFISSIONAIS.slice(0, 1) } },
      };
      await abrir(`?retorno=${CODIGO}`);
      expect(nomeDaTela()).toBe("Escolha a data");
      expect(rascunho()).toMatchObject({ serviceId: "s1", professionalId: "p1" });
    });

    it.each([
      ["código vencido", () => Promise.resolve(null)],
      ["serviço que saiu do agendamento", () => Promise.resolve("de-antes")],
      ["servidor fora", () => Promise.reject(new Error("rede"))],
    ])("%s: abre como sempre, sem aviso", async (_caso, resposta) => {
      abrirRetorno.mockImplementation(resposta);
      await abrir(`?retorno=${CODIGO}`);
      expect(nomeDaTela()).toBe("Escolha o serviço");
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.getByRole<HTMLButtonElement>("button", { name: /Corte/ }).disabled).toBe(false);
    });

    it("código malformado nem pergunta ao servidor", async () => {
      await abrir("?retorno=s1");
      expect(abrirRetorno).not.toHaveBeenCalled();
      expect(nomeDaTela()).toBe("Escolha o serviço");
    });
  });

  it("serviço e profissional válidos: para na data, sem consulta a mais", async () => {
    await abrir("?servico=s1&profissional=p2");
    expect(nomeDaTela()).toBe("Escolha a data");
    expect(rascunho()).toMatchObject({
      serviceId: "s1",
      professionalId: "p2",
      professionalName: "Bia",
      duration: 30,
      price: 40,
      date: null,
      time: null,
    });
    // os profissionais vieram no HTML
    expect(rpc).not.toHaveBeenCalled();
  });

  it("serviço sem profissionais no HTML: consulta só os profissionais dele", async () => {
    await abrir("?servico=s2&profissional=p1");
    expect(nomeDaTela()).toBe("Escolha a data");
    expect(rpc.mock.calls).toEqual([
      ["list_public_booking_professionals", { _shop_id: "loja-1", _service_id: "s2" }],
    ]);
  });

  it.each([
    ["serviço que não é da loja (ou inativo)", "?servico=de-outra-loja&profissional=p1"],
    ["profissional que não faz o serviço nesta loja", "?servico=s1&profissional=de-outra-loja"],
    ["só o serviço", "?servico=s1"],
    ["só o profissional", "?profissional=p1"],
    ["valores vazios", "?servico=&profissional="],
  ])("%s: começa do zero, sem aviso", async (_caso, busca) => {
    guardar({ serviceId: "s1", professionalId: "p1" });
    await abrir(busca);
    expect(nomeDaTela()).toBe("Escolha o serviço");
    expect(rascunho()).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    // a lista aceita toque
    expect(screen.getByRole<HTMLButtonElement>("button", { name: /Corte/ }).disabled).toBe(false);
  });

  it("pedido pela metade não consulta o banco", async () => {
    await abrir("?servico=s2");
    await abrir("?servico=s2&profissional=");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("consulta dos profissionais falhou: começa do zero, sem tela de erro", async () => {
    const falha = Promise.resolve({ data: null, error: new Error("fora do ar") });
    rpc.mockImplementationOnce(() => Object.assign(falha, { abortSignal: () => falha }) as never);
    await abrir("?servico=s2&profissional=p1");
    expect(rpc).toHaveBeenCalledOnce();
    expect(nomeDaTela()).toBe("Escolha o serviço");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/Não foi possível/)).toBeNull();
  });

  it("a URL vence o rascunho antigo do aparelho", async () => {
    guardar({ serviceId: "s2", professionalId: "p2", date: "2099-01-05" });
    await abrir("?servico=s1&profissional=p1");
    expect(rascunho()).toMatchObject({ serviceId: "s1", professionalId: "p1", date: null });
  });

  it.each(["reload", "back_forward"])(
    "ao recarregar ou voltar (%s), o que a pessoa já mudou vale mais que o link",
    async (tipo) => {
      vi.spyOn(window.performance, "getEntriesByType").mockReturnValue([
        { type: tipo } as unknown as PerformanceEntry,
      ]);
      guardar({ serviceId: "s1", professionalId: "p2" });
      await abrir("?servico=s1&profissional=p1");
      expect(rascunho()).toMatchObject({ professionalId: "p2" });
    },
  );

  it("recarregar sem rascunho (armazenamento limpo) ainda usa o link", async () => {
    vi.spyOn(window.performance, "getEntriesByType").mockReturnValue([
      { type: "reload" } as unknown as PerformanceEntry,
    ]);
    await abrir("?servico=s1&profissional=p1");
    expect(nomeDaTela()).toBe("Escolha a data");
  });

  it("sem parâmetros: igual a antes, e o rascunho vale", async () => {
    guardar({ serviceId: "s1", professionalId: "p2" });
    await abrir("");
    expect(nomeDaTela()).toBe("Escolha a data");
    expect(rascunho()).toMatchObject({ professionalId: "p2" });
  });

  it("sem parâmetros e sem rascunho: começa pela lista de serviços", async () => {
    await abrir("?utm_source=whatsapp");
    expect(nomeDaTela()).toBe("Escolha o serviço");
  });
});

describe("/agendar com ?data= (o dia que a busca escolheu)", () => {
  const hoje = hojeDaPlataforma();
  const em = (n: number) => somarDias(hoje, n);
  const diasMarcados = () =>
    screen
      .queryAllByRole("button")
      .filter(
        (b) => b.getAttribute("aria-pressed") === "true" && /min-w-\[64px\]/.test(b.className),
      );

  beforeEach(() => {
    dadosDaRota = { diasFechados: [], diasFechadosIncertos: false, catalogo: CATALOGO };
    window.sessionStorage.clear();
    rpc.mockClear();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("dia válido: chega à etapa de data com o dia marcado, sem horário escolhido", async () => {
    await abrir(`?servico=s1&profissional=p2&data=${em(2)}`);
    expect(nomeDaTela()).toBe("Escolha a data");
    expect(diasMarcados()).toHaveLength(1);
    expect(rascunho()).toMatchObject({ date: em(2), time: null });
    // continua na etapa de data: nada de confirmação, nada de horário
    expect(screen.queryByText(/formulário|Seus dados/)).toBeNull();
  });

  it("só ?data=: o dia entra quando a pessoa chega à etapa de data", async () => {
    await abrir(`?data=${em(1)}`);
    expect(nomeDaTela()).toBe("Escolha o serviço");
    expect(diasMarcados()).toHaveLength(0);
    await act(async () => {
      screen.getByRole("button", { name: /Corte/ }).click();
      await new Promise((ok) => setTimeout(ok, 0));
    });
    await act(async () => {
      (await screen.findByRole("button", { name: /Bia/ })).click();
      await new Promise((ok) => setTimeout(ok, 0));
    });
    expect(nomeDaTela()).toBe("Escolha a data");
    expect(diasMarcados()).toHaveLength(1);
    expect(rascunho()).toMatchObject({ date: em(1) });
  });

  it.each([
    ["no passado", () => `?servico=s1&profissional=p2&data=${somarDias(hojeDaPlataforma(), -1)}`],
    [
      "além da faixa de 14 dias",
      () => `?servico=s1&profissional=p2&data=${somarDias(hojeDaPlataforma(), 14)}`,
    ],
    ["que não existe", () => "?servico=s1&profissional=p2&data=2030-02-30"],
    ["em formato errado", () => "?servico=s1&profissional=p2&data=amanha"],
  ])("dia %s: ignorado em silêncio, abre como sempre", async (_c, busca) => {
    await abrir(busca());
    expect(nomeDaTela()).toBe("Escolha a data");
    expect(diasMarcados()).toHaveLength(0);
    expect(rascunho()).toMatchObject({ date: null });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("dia em que a loja não abre: ignorado", async () => {
    const fechado = new Date(`${em(2)}T12:00:00`).getDay();
    dadosDaRota = { ...dadosDaRota, diasFechados: [fechado] };
    await abrir(`?servico=s1&profissional=p2&data=${em(2)}`);
    expect(diasMarcados()).toHaveLength(0);
    expect(rascunho()).toMatchObject({ date: null });
  });

  it("depois de 'Trocar data' o ?data= não volta a mandar (vale uma vez por abertura)", async () => {
    guardar({ serviceId: "s1", professionalId: "p2", date: em(5) });
    await abrir(`?data=${em(1)}`);
    await act(async () => {
      (await screen.findByRole("button", { name: "Trocar data" })).click();
      await new Promise((ok) => setTimeout(ok, 0));
    });
    expect(diasMarcados()).toHaveLength(0);
    expect(rascunho()).toMatchObject({ date: null });
  });

  it("o rascunho vence: dia já escolhido pela pessoa não é trocado pelo da URL", async () => {
    guardar({ serviceId: "s1", professionalId: "p2", date: em(5) });
    await abrir(`?data=${em(1)}`);
    expect(nomeDaTela()).toBe("Escolha a data");
    expect(rascunho()).toMatchObject({ date: em(5) });
  });
});
