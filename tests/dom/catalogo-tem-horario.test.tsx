// R57 F3: filtros "Quando" e etiqueta de "próximo horário" no catálogo. O jsdom não aplica CSS:
// o teste confere estados, textos, ordem, links e quantas consultas saem.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ navigate: vi.fn(), buscar: vi.fn(), consultar: vi.fn() }));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
  useElementScrollRestoration: () => undefined,
}));
vi.mock("@/lib/loja/catalogo-perto.functions", () => ({
  RAIOS_KM: [5, 10, 25, 50],
  buscarCatalogoPerto: mocks.buscar,
}));
vi.mock("@/lib/loja/tem-horario.functions", () => ({ consultarTemHorario: mocks.consultar }));

import { BarberCatalog } from "@/components/catalog/barber-catalog";
import {
  amanhaDaPlataforma,
  hojeDaPlataforma,
  ultimoDiaDaBusca,
} from "@/lib/loja/tem-horario-pagina";
import { DIAS_NA_ETAPA_DE_DATA } from "@/lib/link-de-agendamento";
import { somarDias } from "@/lib/shop-clock";

const semMais = vi.fn();
const ID = (n: number) => `${String(n).padStart(8, "0")}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`;
const loja = (n: number, extra: object = {}) => ({
  profile_id: `p${n}`,
  pre_registration_id: null,
  shop_id: ID(n),
  slug: `loja-${n}`,
  name: `Loja ${n}`,
  claim_state: "CLAIMED",
  booking_enabled: true,
  published: true,
  image_url: null,
  services: [],
  ramos: [],
  ...extra,
});
const pagina = (itens: object[]) =>
  ({ items: itens, tem_mais: false, proximo_cursor: null }) as never;
const base = {
  q: "",
  uf: "",
  cidade: "",
  bairro: "",
  servico: "Corte",
  disponibilidade: "" as "" | "sim",
};
const resposta = (dia: string, lojas: Array<{ n: number; tem: boolean; primeiro?: string }>) => ({
  dia,
  lojas: lojas.map((l) => ({ shopId: ID(l.n), tem: l.tem, primeiro: l.primeiro ?? null })),
});

describe("catálogo: filtro Quando e etiqueta de horário", () => {
  beforeEach(() => {
    mocks.navigate.mockReset();
    mocks.consultar.mockReset();
  });
  afterEach(cleanup);

  it("sem serviço aplicado os chips não aparecem e a linha diz o que fazer", () => {
    render(
      <BarberCatalog
        pedirMais={semMais}
        result={pagina([loja(1)])}
        search={{ ...base, servico: "" }}
      />,
    );
    expect(screen.getByText("Escolha um serviço para ver quem tem horário.")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Quando" })).toBeNull();
    expect(mocks.consultar).not.toHaveBeenCalled();
  });

  it("com serviço, o grupo Quando tem Qualquer dia, Hoje, Amanhã e Escolher dia; Hoje vai para a URL", () => {
    render(<BarberCatalog pedirMais={semMais} result={pagina([loja(1)])} search={base} />);
    const grupo = screen.getByRole("group", { name: "Quando" });
    expect(within(grupo).getByRole("button", { name: "Qualquer dia" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    fireEvent.click(within(grupo).getByRole("button", { name: "Hoje" }));
    expect(mocks.navigate).toHaveBeenCalledWith(
      expect.objectContaining({
        search: expect.objectContaining({ data: hojeDaPlataforma(), servico: "Corte" }),
      }),
    );
    // "Escolher dia" é um campo de data limitado ao que a etapa de data do /agendar oferece (14 dias)
    const campo = within(grupo).getByLabelText("Escolher dia") as HTMLInputElement;
    expect(campo.type).toBe("date");
    expect(campo.min).toBe(hojeDaPlataforma());
    expect(campo.max).toBe(ultimoDiaDaBusca(hojeDaPlataforma()));
    expect(campo.max).toBe(somarDias(hojeDaPlataforma(), DIAS_NA_ETAPA_DE_DATA - 1));
  });

  it("uma consulta só para a página; etiqueta, ordem e link só depois da resposta", async () => {
    const hoje = hojeDaPlataforma();
    mocks.consultar.mockResolvedValue(
      resposta(hoje, [
        { n: 1, tem: false },
        { n: 2, tem: true, primeiro: "15:30" },
        { n: 3, tem: false },
      ]),
    );
    render(
      <BarberCatalog
        pedirMais={semMais}
        result={pagina([loja(1), loja(2), loja(3)])}
        search={{ ...base, data: hoje }}
      />,
    );
    // enquanto carrega, o esqueleto ocupa o lugar e nada é afirmado
    expect(screen.queryByText(/Próximo horário/)).toBeNull();
    expect(screen.queryByText(/Sem horário/)).toBeNull();
    const link = await screen.findByRole("link", { name: "Próximo horário: hoje 15:30" });
    // leva o dia escolhido ao agendamento (só o dia: serviço por nome e horário o fluxo não aceita)
    expect(link).toHaveAttribute("href", `/agendar/loja-2?data=${hoje}`);
    expect(mocks.consultar).toHaveBeenCalledTimes(1);
    expect(mocks.consultar.mock.calls[0]![0].data).toEqual({
      shopIds: [ID(1), ID(2), ID(3)],
      servico: "Corte",
      dia: hoje,
    });
    expect(screen.getAllByText("Sem horário hoje")).toHaveLength(2);
    // quem tem horário vem primeiro, e a interface diz que é só desta página
    const titulos = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(titulos.slice(0, 3)).toEqual(["Loja 2", "Loja 1", "Loja 3"]);
    expect(await screen.findByText("Com horário primeiro em cada grupo carregado")).toBeTruthy();
    // um resumo só para leitor de tela
    expect(
      screen.getByText(
        "1 de 3 estabelecimentos com agendamento online desta lista com horário hoje.",
      ),
    ).toBeTruthy();
    // "Ver amanhã" só nas lojas sem horário de hoje
    const ver = screen.getAllByRole("button", { name: "Ver amanhã" });
    expect(ver).toHaveLength(2);
    fireEvent.click(ver[0]!);
    expect(mocks.navigate).toHaveBeenCalledWith(
      expect.objectContaining({ search: expect.objectContaining({ data: amanhaDaPlataforma() }) }),
    );
  });

  it("falha ou limite: 'Não deu para conferir agora' com nova tentativa, nunca 'sem horário'", async () => {
    const hoje = hojeDaPlataforma();
    mocks.consultar.mockRejectedValueOnce(new Error("rate_limit_exceeded"));
    mocks.consultar.mockResolvedValueOnce(resposta(hoje, [{ n: 5, tem: true, primeiro: "10:00" }]));
    render(
      <BarberCatalog
        pedirMais={semMais}
        result={pagina([loja(5)])}
        search={{ ...base, servico: "Barba", data: hoje }}
      />,
    );
    const aviso = await screen.findByText("Não deu para conferir agora.");
    expect(aviso).toBeTruthy();
    expect(screen.queryByText(/Sem horário/)).toBeNull();
    // a lista não foi reordenada nem anunciada como pronta
    expect(screen.queryByText("Com horário primeiro em cada grupo carregado")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByRole("link", { name: "Próximo horário: hoje 10:00" })).toBeTruthy();
    expect(mocks.consultar).toHaveBeenCalledTimes(2);
  });

  it("sem dia escolhido, nenhuma consulta sai; perfil não reivindicado e sem agenda ficam de fora", async () => {
    render(
      <BarberCatalog
        pedirMais={semMais}
        result={pagina([loja(1)])}
        search={{ ...base, servico: "Manicure" }}
      />,
    );
    expect(mocks.consultar).not.toHaveBeenCalled();
    cleanup();
    const hoje = hojeDaPlataforma();
    mocks.consultar.mockResolvedValue(resposta(hoje, [{ n: 1, tem: true, primeiro: "08:00" }]));
    render(
      <BarberCatalog
        pedirMais={semMais}
        result={pagina([
          loja(1),
          loja(2, { claim_state: "UNCLAIMED", published: false }),
          loja(3, { booking_enabled: false }),
        ])}
        search={{ ...base, servico: "Manicure", data: hoje }}
      />,
    );
    await screen.findByRole("link", { name: "Próximo horário: hoje 08:00" });
    expect(mocks.consultar.mock.calls[0]![0].data.shopIds).toEqual([ID(1)]);
  });

  it("lista vazia com dia: mensagem com o serviço e as saídas", () => {
    const hoje = hojeDaPlataforma();
    render(
      <BarberCatalog pedirMais={semMais} result={pagina([])} search={{ ...base, data: hoje }} />,
    );
    expect(screen.getByText("Nenhum lugar com horário hoje para Corte.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ver amanhã" })).toBeTruthy();
    // o chip do grupo e o botão da lista vazia limpam o dia
    const limpar = screen.getAllByRole("button", { name: "Qualquer dia" });
    expect(limpar).toHaveLength(2);
    fireEvent.click(limpar[1]!);
    expect(mocks.navigate).toHaveBeenCalledWith(
      expect.objectContaining({ search: expect.objectContaining({ data: "" }) }),
    );
  });

  it("trocar o dia nunca mistura o dia novo com o horário do dia velho", async () => {
    const hoje = hojeDaPlataforma();
    mocks.consultar.mockResolvedValueOnce(resposta(hoje, [{ n: 7, tem: true, primeiro: "15:30" }]));
    // a consulta de amanhã fica pendente: a tela não pode afirmar nada antes dela
    mocks.consultar.mockReturnValueOnce(new Promise(() => {}));
    render(
      <BarberCatalog
        pedirMais={semMais}
        result={pagina([loja(7)])}
        search={{ ...base, servico: "Hidratação", data: hoje }}
      />,
    );
    await screen.findByRole("link", { name: "Próximo horário: hoje 15:30" });
    fireEvent.click(screen.getByRole("button", { name: "Amanhã" }));
    await waitFor(() => expect(mocks.consultar).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/Próximo horário/)).toBeNull();
    expect(screen.queryByText("Com horário primeiro em cada grupo carregado")).toBeNull();
  });

  it("servidor diz que tem horário sem dizer qual: nunca vira 'sem horário'", async () => {
    const hoje = hojeDaPlataforma();
    mocks.consultar.mockResolvedValue(resposta(hoje, [{ n: 8, tem: true }]));
    render(
      <BarberCatalog
        pedirMais={semMais}
        result={pagina([loja(8)])}
        search={{ ...base, servico: "Escova", data: hoje }}
      />,
    );
    expect(
      await screen.findByRole("link", { name: /Tem horário: confira ao agendar/ }),
    ).toBeTruthy();
    expect(screen.queryByText(/Sem horário/)).toBeNull();
  });

  it("dia digitado fora da janela (além do último dia da etapa de data) não vira filtro", () => {
    render(<BarberCatalog pedirMais={semMais} result={pagina([loja(1)])} search={base} />);
    const campo = within(screen.getByRole("group", { name: "Quando" })).getByLabelText(
      "Escolher dia",
    );
    fireEvent.change(campo, { target: { value: "2999-01-01" } });
    // o primeiro dia depois da etapa de data do /agendar também não serve
    fireEvent.change(campo, {
      target: { value: somarDias(hojeDaPlataforma(), DIAS_NA_ETAPA_DE_DATA) },
    });
    expect(mocks.navigate).not.toHaveBeenCalled();
    // o último dia que o /agendar oferece serve
    const ultimo = ultimoDiaDaBusca(hojeDaPlataforma());
    fireEvent.change(campo, { target: { value: ultimo } });
    expect(mocks.navigate).toHaveBeenCalledWith(
      expect.objectContaining({ search: expect.objectContaining({ data: ultimo }) }),
    );
  });

  it("resposta tardia de um dia que já foi trocado não mexe na tela", async () => {
    const hoje = hojeDaPlataforma();
    const amanha = amanhaDaPlataforma();
    let liberarHoje!: (v: unknown) => void;
    mocks.consultar.mockReturnValueOnce(new Promise((ok) => (liberarHoje = ok)));
    mocks.consultar.mockResolvedValueOnce(
      resposta(amanha, [{ n: 21, tem: true, primeiro: "09:00" }]),
    );
    render(
      <BarberCatalog
        pedirMais={semMais}
        result={pagina([loja(21)])}
        search={{ ...base, servico: "Sobrancelha", data: hoje }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Amanhã" }));
    await screen.findByRole("link", { name: "Próximo horário: amanhã 09:00" });
    // a de hoje chega DEPOIS, com outro horário: nada muda
    await act(async () => {
      liberarHoje(resposta(hoje, [{ n: 21, tem: true, primeiro: "18:00" }]));
    });
    expect(screen.getByRole("link", { name: "Próximo horário: amanhã 09:00" })).toBeTruthy();
    expect(screen.queryByText(/18:00/)).toBeNull();
  });

  it("voltar ao mesmo dia antes de o outro responder: esqueleto, nunca o horário de antes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // meio do dia: o teste avança 61 s, e no último minuto "hoje" viraria outro dia
    vi.setSystemTime(new Date("2026-12-28T15:00:00Z"));
    try {
      const hoje = hojeDaPlataforma();
      mocks.consultar.mockResolvedValueOnce(
        resposta(hoje, [{ n: 22, tem: true, primeiro: "15:30" }]),
      );
      // a consulta de amanhã nunca volta, e a de hoje (de novo, com o cache de 60 s já vencido) também não
      mocks.consultar.mockReturnValueOnce(new Promise(() => {}));
      mocks.consultar.mockReturnValueOnce(new Promise(() => {}));
      render(
        <BarberCatalog
          pedirMais={semMais}
          result={pagina([loja(22)])}
          search={{ ...base, servico: "Cílios", data: hoje }}
        />,
      );
      await screen.findByRole("link", { name: "Próximo horário: hoje 15:30" });
      fireEvent.click(screen.getByRole("button", { name: "Amanhã" }));
      await waitFor(() => expect(mocks.consultar).toHaveBeenCalledTimes(2));
      vi.setSystemTime(Date.now() + 61_000);
      fireEvent.click(screen.getByRole("button", { name: "Hoje" }));
      await waitFor(() => expect(mocks.consultar).toHaveBeenCalledTimes(3));
      expect(screen.queryByText(/15:30/)).toBeNull();
      expect(screen.queryByText(/Próximo horário/)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("sair do perto de mim devolve o dia da URL (lista e etiqueta voltam a falar do mesmo dia)", async () => {
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: {
        getCurrentPosition: (ok: PositionCallback) =>
          ok({ coords: { latitude: -15.8, longitude: -47.88 } } as GeolocationPosition),
      },
    });
    try {
      mocks.buscar.mockResolvedValue({ items: [loja(23)], tem_mais: false, proximo_cursor: null });
      mocks.consultar.mockResolvedValue(
        resposta(amanhaDaPlataforma(), [{ n: 23, tem: true, primeiro: "09:00" }]),
      );
      render(
        <BarberCatalog
          pedirMais={semMais}
          result={pagina([loja(23)])}
          search={{ ...base, servico: "Massagem" }}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: /perto de mim/i }));
      await screen.findByText("Sair do perto de mim");
      fireEvent.click(screen.getByRole("button", { name: "Amanhã" }));
      await waitFor(() =>
        expect(mocks.buscar.mock.calls.at(-1)![0].data.data).toBe(amanhaDaPlataforma()),
      );
      expect(screen.getByRole("button", { name: "Amanhã" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      fireEvent.click(screen.getByRole("button", { name: /Sair do perto de mim/ }));
      // a URL não tinha dia: volta a "Qualquer dia"
      expect(screen.getByRole("button", { name: "Qualquer dia" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    } finally {
      Reflect.deleteProperty(navigator, "geolocation");
    }
  });

  it("o filtro 'Agendamento online' continua como estava", () => {
    render(<BarberCatalog pedirMais={semMais} result={pagina([loja(1)])} search={base} />);
    const campo = screen.getByLabelText("Agendamento online", { selector: "select" });
    expect(Array.from((campo as HTMLSelectElement).options).map((o) => o.value)).toEqual([
      "",
      "sim",
    ]);
  });
});
