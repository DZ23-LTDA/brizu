import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MarketplaceShop } from "@/lib/marketplace/marketplace.functions";

/* Destaque patrocinado (20261124003640): selo, tela do estabelecimento e painel da plataforma. */
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const rpc = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: unknown) => ({ options: opcoes }),
  Link: ({ to, children, ...resto }: { to: string; children: React.ReactNode }) => (
    <a href={to} {...resto}>
      {children}
    </a>
  ),
}));
vi.mock("sonner", () => ({ toast }));

const { DestaqueDaLoja } = await import("@/components/admin/destaque-da-loja");
const { ShopCard } = await import("@/components/marketplace/shop-card");
const { Route } = await import("@/routes/_authenticated/platform.destaques");
const { CURRENT_VERTICAL } = await import("@/lib/marketplace/current-vertical");
const { default: axe } = await import("axe-core");
const Painel = (Route as unknown as { options: { component: () => React.ReactElement } }).options
  .component;

const semViolacao = async (no: Element) => {
  const r = await axe.run(no, { rules: { "color-contrast": { enabled: false } } });
  expect(r.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
};

const loja = (premium: boolean): MarketplaceShop => ({
  id: "s1",
  slug: "loja",
  name: "Loja Um",
  logo_url: null,
  cover_url: null,
  address: null,
  city: "Campinas",
  state: "SP",
  latitude: null,
  longitude: null,
  business_type: "barbearia",
  primary_color: null,
  premium,
  avg_rating: 0,
  reviews_count: 0,
  segments: [],
});

const semVenda = {
  venda_ligada: false,
  vagas: 3,
  assumido: true,
  na_vitrine: true,
  pacotes: null,
  ultimo_fim: null,
  atual: null,
};
const atual = {
  fim: "2027-01-10T15:00:00Z",
  ramo: "barbearia",
  cidade: "Campinas",
  uf: "SP",
  participantes: 6,
  no_ar: true,
  mudou_de_lugar: false,
};

beforeEach(() => {
  rpc.mockReset();
  toast.error.mockReset();
  toast.success.mockReset();
});

describe("selo na vitrine", () => {
  it("só o destacado leva o selo Patrocinado", () => {
    const { rerender } = render(<ShopCard shop={loja(true)} vertical={CURRENT_VERTICAL} />);
    expect(screen.getByText("Patrocinado")).toBeTruthy();
    rerender(<ShopCard shop={loja(false)} vertical={CURRENT_VERTICAL} />);
    expect(screen.queryByText("Patrocinado")).toBeNull();
  });
});

describe("destaque na tela do estabelecimento", () => {
  const responde = (data: unknown) => rpc.mockResolvedValue({ data, error: null });

  it("venda desligada: nem preço nem botão de contratar", async () => {
    responde(semVenda);
    const { container } = render(<DestaqueDaLoja shopId="s1" fuso="America/Manaus" />);
    await screen.findByText("O destaque ainda não está à venda.", { exact: false });
    expect(screen.queryByText(/R\$/)).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(rpc).toHaveBeenCalledWith("brizu_destaque_da_loja", { _shop_id: "s1" });
    await semViolacao(container);
  });

  it("venda ligada: mostra os pacotes e leva ao contato, sem cobrar na tela", async () => {
    responde({
      ...semVenda,
      venda_ligada: true,
      pacotes: [{ dias: 7, preco_cents: 4990 }],
    });
    render(<DestaqueDaLoja shopId="s1" fuso="America/Manaus" />);
    await screen.findByText(/7 dias: R\$\s49,90/);
    expect(screen.getByRole("link", { name: /contratar/ }).getAttribute("href")).toBe("/contato");
  });

  it("quem não pode ser destacado não vê preço, só o motivo", async () => {
    responde({
      ...semVenda,
      venda_ligada: true,
      assumido: false,
      pacotes: [{ dias: 7, preco_cents: 4990 }],
    });
    render(<DestaqueDaLoja shopId="s1" fuso="America/Manaus" />);
    await screen.findByText(/perfil assumido pelo dono/);
    expect(screen.queryByText(/R\$/)).toBeNull();
  });

  it("com rodízio, diz a parte do tempo; fora da cidade, avisa", async () => {
    responde({ ...semVenda, atual });
    const { unmount } = render(<DestaqueDaLoja shopId="s1" fuso="America/Manaus" />);
    await screen.findByText(/cerca de 50% do tempo/);
    expect(screen.getByText("No topo agora")).toBeTruthy();
    unmount();
    responde({ ...semVenda, atual: { ...atual, no_ar: false, mudou_de_lugar: true } });
    render(<DestaqueDaLoja shopId="s1" fuso="America/Manaus" />);
    await screen.findByText(/mudou de cidade ou de ramo/);
    expect(screen.getByText("Fora do topo agora")).toBeTruthy();
    // a contagem é do grupo antigo: com mais participantes que vagas, ela não pode aparecer
    expect(atual.participantes).toBeGreaterThan(3);
    expect(screen.queryByText(/revezam|% do tempo/)).toBeNull();
  });

  it("destaque vencido diz quando acabou; fora da vitrine explica por que não sai no topo", async () => {
    responde({ ...semVenda, ultimo_fim: "2026-12-01T03:30:00Z" });
    const { unmount } = render(<DestaqueDaLoja shopId="s1" fuso="America/Manaus" />);
    // no relógio do estabelecimento (Manaus), não no do navegador
    await screen.findByText(/terminou em 30\/11\/2026/);
    unmount();
    responde({ ...semVenda, na_vitrine: false, atual: { ...atual, no_ar: false } });
    render(<DestaqueDaLoja shopId="s1" fuso="America/Manaus" />);
    await screen.findByText(/não está aparecendo na vitrine/);
    expect(screen.queryByText(/% do tempo/)).toBeNull();
  });

  it("sem permissão não mostra nada; falha oferece tentar de novo", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "so_responsavel" } });
    const { container, unmount } = render(<DestaqueDaLoja shopId="s1" fuso="America/Manaus" />);
    await waitFor(() => expect(container.textContent).toBe(""));
    unmount();
    rpc.mockResolvedValueOnce({ data: null, error: { message: "boom" } });
    render(<DestaqueDaLoja shopId="s1" fuso="America/Manaus" />);
    await screen.findByRole("alert");
    responde(semVenda);
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await screen.findByText("Venda desligada");
  });
});

const painel = {
  venda_ligada: false,
  vagas: 3,
  max_participantes: 9,
  pacotes: [
    { dias: 7, preco_cents: null },
    { dias: 15, preco_cents: null },
    { dias: 30, preco_cents: null },
  ],
  grupos: [
    {
      uf: "SP",
      city_slug: "campinas",
      ramo: "barbearia",
      participantes: 4,
      itens: [
        {
          id: "d1",
          nome: "Loja Um",
          slug: "loja-um",
          dias: 7,
          fim: "2027-01-10T15:00:00Z",
          origem: "plataforma",
          posicao: 0,
        },
        {
          id: "d2",
          nome: "Loja Dois",
          slug: "loja-dois",
          dias: 7,
          fim: "2027-01-10T15:00:00Z",
          origem: "plataforma",
          posicao: null,
        },
      ],
    },
  ],
};

describe("painel da plataforma", () => {
  beforeEach(() => {
    rpc.mockImplementation(async (nome: string) => {
      if (nome === "brizu_destaque_painel") return { data: painel, error: null };
      if (nome === "brizu_destaque_buscar")
        return {
          data: {
            shop_id: "s9",
            nome: "Loja Nove",
            ramos: ["barbearia", "salao"],
            cidade: "Campinas",
            uf: "SP",
            assumido: true,
            na_vitrine: true,
          },
          error: null,
        };
      return { data: null, error: null };
    });
  });

  it("mostra a venda desligada, quem está no ar e quem espera, sem violação de acessibilidade", async () => {
    const { container } = render(<Painel />);
    await screen.findByText("Desligada");
    expect(screen.getByText("No ar agora")).toBeTruthy();
    expect(screen.getByText("Aguardando a vez")).toBeTruthy();
    expect(screen.getByText(/4 de 9 lugares ocupados .* para 3 posições, revezando/)).toBeTruthy();
    await semViolacao(container);
  });

  it("salva preços em centavos sem ligar a venda sozinho", async () => {
    render(<Painel />);
    fireEvent.change(await screen.findByLabelText("Preço de 7 dias (R$)"), {
      target: { value: "49,90" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salvar configuração" }));
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith("brizu_destaque_configurar", {
        _venda_ligada: false,
        _vagas: 3,
        _max_participantes: 9,
        _preco_7: 4990,
        _preco_15: null,
        _preco_30: null,
      }),
    );
  });

  it("preço ilegível não sai da tela", async () => {
    render(<Painel />);
    fireEvent.change(await screen.findByLabelText("Preço de 15 dias (R$)"), {
      target: { value: "12abc" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salvar configuração" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(rpc).not.toHaveBeenCalledWith("brizu_destaque_configurar", expect.anything());
  });

  it("busca pelo link e concede no ramo e prazo escolhidos", async () => {
    render(<Painel />);
    fireEvent.change(await screen.findByLabelText(/Link do estabelecimento/), {
      target: { value: "loja-nove" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Buscar" }));
    fireEvent.change(await screen.findByLabelText("Ramo"), { target: { value: "salao" } });
    fireEvent.change(screen.getByLabelText("Duração"), { target: { value: "15" } });
    fireEvent.click(screen.getByRole("button", { name: "Conceder destaque" }));
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith("brizu_destaque_conceder", {
        _shop_id: "s9",
        _ramo: "salao",
        _dias: 15,
      }),
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
  });

  it("cidade mudou entre a busca e a concessão: não concede e pede para conferir", async () => {
    let cidade = "Manaus";
    rpc.mockImplementation(async (nome: string) => {
      if (nome === "brizu_destaque_painel") return { data: painel, error: null };
      return {
        data: {
          shop_id: "s9",
          nome: "Salão Nove",
          ramos: ["salao"],
          cidade,
          uf: "AM",
          assumido: true,
          na_vitrine: true,
        },
        error: null,
      };
    });
    render(<Painel />);
    fireEvent.change(await screen.findByLabelText(/Link do estabelecimento/), {
      target: { value: "salao-nove" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Buscar" }));
    const conceder = await screen.findByRole("button", { name: "Conceder destaque" });
    cidade = "Itacoatiara";
    fireEvent.click(conceder);
    await screen.findByText(/Itacoatiara/);
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("mudou desde a busca"));
    expect(rpc).not.toHaveBeenCalledWith("brizu_destaque_conceder", expect.anything());
  });

  it.each([
    ["saiu da vitrine", { na_vitrine: false }],
    ["deixou de ter o ramo escolhido", { ramos: ["barbearia"] }],
    ["deixou de ser perfil assumido", { assumido: false }],
  ])("o estabelecimento %s entre a busca e a concessão: não concede", async (_caso, mudanca) => {
    const antes = {
      shop_id: "s9",
      nome: "Salão Nove",
      ramos: ["salao"],
      cidade: "Manaus",
      uf: "AM",
      assumido: true,
      na_vitrine: true,
    };
    let agora = antes;
    rpc.mockImplementation(async (nome: string) => ({
      data: nome === "brizu_destaque_painel" ? painel : agora,
      error: null,
    }));
    render(<Painel />);
    fireEvent.change(await screen.findByLabelText(/Link do estabelecimento/), {
      target: { value: "salao-nove" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Buscar" }));
    const conceder = await screen.findByRole("button", { name: "Conceder destaque" });
    agora = { ...antes, ...mudanca };
    fireEvent.click(conceder);
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("mudou desde a busca")),
    );
    expect(rpc).not.toHaveBeenCalledWith("brizu_destaque_conceder", expect.anything());
  });

  it("a recusa do banco vira frase, nunca o código", async () => {
    rpc.mockImplementation(async (nome: string) =>
      nome === "brizu_destaque_painel"
        ? { data: painel, error: null }
        : { data: null, error: { message: "sem_vaga" } },
    );
    render(<Painel />);
    fireEvent.change(await screen.findByLabelText("Preço de 7 dias (R$)"), {
      target: { value: "1,00" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salvar configuração" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("Sem vaga")),
    );
  });

  it("encerrar pede o motivo de pelo menos 10 letras", async () => {
    render(<Painel />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Encerrar" }))[0]!);
    const confirmar = screen.getByRole("button", { name: "Encerrar destaque" });
    expect((confirmar as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Motivo"), {
      target: { value: "pedido do estabelecimento" },
    });
    fireEvent.click(confirmar);
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith("brizu_destaque_encerrar", {
        _destaque_id: "d1",
        _motivo: "pedido do estabelecimento",
      }),
    );
  });

  it("falha na leitura não vira lista vazia", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    render(<Painel />);
    await screen.findByRole("alert");
    expect(screen.queryByText("Nenhum destaque em andamento.")).toBeNull();
  });
});
