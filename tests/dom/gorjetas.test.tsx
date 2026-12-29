import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RamosDaTelaProvider } from "@/hooks/use-texto-do-ramo";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  respostas: {} as Record<string, unknown>,
  rpcs: [] as { nome: string; args: Record<string, unknown> }[],
  sucesso: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: mocks.sucesso, error: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args: Record<string, unknown>) => {
      mocks.rpcs.push({ nome, args });
      return Promise.resolve(mocks.respostas[nome] ?? { data: null, error: null });
    },
  },
}));

const { GorjetasAEntregar } = await import("@/components/gorjetas/gorjetas-a-entregar");
const { MinhasGorjetas } = await import("@/components/gorjetas/minhas-gorjetas");
const { GorjetasNoCaixa } = await import("@/components/gorjetas/gorjetas-no-caixa");
const { GorjetasDaComanda } = await import("@/components/gorjetas/gorjetas-da-comanda");

const abrir = (filho: ReactNode) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {filho}
    </QueryClientProvider>,
  );
const pedidos = (nome: string) => mocks.rpcs.filter((r) => r.nome === nome);
const ok = (data: unknown) => ({ data, error: null });

const LISTA = {
  a_entregar: [
    {
      profissional_id: "ana",
      nome: "Ana Prova",
      na_equipe: false,
      total_cents: 1500,
      gorjetas: [
        { id: "g1", valor_cents: 1000, forma: "pix", registrada_em: "2026-12-20T15:00:00Z" },
        { id: "g2", valor_cents: 500, forma: "cash", registrada_em: "2026-12-21T15:00:00Z" },
      ],
    },
  ],
  entregues: [
    {
      id: "g0",
      nome: "Bia Prova",
      valor_cents: 700,
      forma: "pix",
      entregue_em: "2026-12-19T15:00:00Z",
      entregue_por: "Dona",
      nao_desfaz: "OUTRO_DIA",
    },
  ],
};

beforeEach(() => {
  mocks.rpcs = [];
  mocks.respostas = {};
  mocks.sucesso.mockReset();
});
afterEach(cleanup);

describe("a dona entrega as gorjetas", () => {
  it("vê quem saiu da equipe pelo nome e entrega tudo, uma vez, na forma escolhida", async () => {
    mocks.respostas = {
      brizu_gorjetas_da_loja: ok(LISTA),
      brizu_entregar_gorjetas: ok({ ok: true }),
    };
    abrir(<GorjetasAEntregar loja="loja" fuso="America/Sao_Paulo" />);
    expect(await screen.findByText("Ana Prova")).toBeInTheDocument();
    expect(screen.getByText("Fora da equipe")).toBeInTheDocument();
    expect(screen.getByText("Só é possível desfazer no mesmo dia.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Entregar gorjetas de Ana Prova" }));
    // nenhuma forma vem marcada: sem escolher, nada é enviado
    fireEvent.click(await screen.findByRole("button", { name: /Registrar entrega/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Escolha a forma.");
    expect(pedidos("brizu_entregar_gorjetas")).toHaveLength(0);
    fireEvent.click(screen.getByRole("radio", { name: "Dinheiro" }));
    const confirmar = screen.getByRole("button", { name: /Registrar entrega/ });
    fireEvent.click(confirmar);
    fireEvent.click(confirmar);
    await waitFor(() => expect(mocks.sucesso).toHaveBeenCalled());
    expect(pedidos("brizu_entregar_gorjetas").map((p) => p.args)).toEqual([
      { _shop_id: "loja", _ids: ["g1", "g2"], _forma: "cash" },
    ]);
  });

  it("caixa fechado: a janela continua aberta com o motivo", async () => {
    mocks.respostas = {
      brizu_gorjetas_da_loja: ok(LISTA),
      brizu_entregar_gorjetas: ok({ ok: false, code: "CAIXA_FECHADO" }),
    };
    abrir(<GorjetasAEntregar loja="loja" fuso="America/Sao_Paulo" />);
    fireEvent.click(await screen.findByRole("button", { name: "Entregar gorjetas de Ana Prova" }));
    fireEvent.click(await screen.findByRole("radio", { name: "Dinheiro" }));
    fireEvent.click(screen.getByRole("button", { name: /Registrar entrega/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/caixa está fechado/);
    expect(mocks.sucesso).not.toHaveBeenCalled();
  });

  it("para quem não é dona nem sócia, a lista não existe; se falhar, dá para tentar de novo", async () => {
    mocks.respostas.brizu_gorjetas_da_loja = { data: null, error: { code: "42501", message: "x" } };
    const r = abrir(<GorjetasAEntregar loja="loja" fuso="America/Sao_Paulo" />);
    await waitFor(() => expect(pedidos("brizu_gorjetas_da_loja")).toHaveLength(1));
    await waitFor(() => expect(r.container).toBeEmptyDOMElement());
    cleanup();
    mocks.respostas.brizu_gorjetas_da_loja = { data: null, error: { code: "57014", message: "x" } };
    abrir(<GorjetasAEntregar loja="loja" fuso="America/Sao_Paulo" />);
    expect(await screen.findByRole("button", { name: /Tentar/ })).toBeInTheDocument();
  });
});

describe("o profissional vê as próprias", () => {
  it("quanto tem a receber, e a situação de cada uma", async () => {
    mocks.respostas.brizu_minhas_gorjetas = ok({
      a_receber_cents: 1000,
      gorjetas: [
        {
          id: "a",
          valor_cents: 1000,
          registrada_em: "2026-12-20T15:00:00Z",
          entregue_em: null,
          devolvida: false,
        },
        {
          id: "b",
          valor_cents: 500,
          registrada_em: "2026-12-19T15:00:00Z",
          entregue_em: "2026-12-20T15:00:00Z",
          devolvida: false,
        },
        {
          id: "c",
          valor_cents: 300,
          registrada_em: "2026-12-18T15:00:00Z",
          entregue_em: null,
          devolvida: true,
        },
      ],
    });
    abrir(<MinhasGorjetas loja="loja" fuso="America/Sao_Paulo" />);
    expect(await screen.findByText("A receber")).toBeInTheDocument();
    expect(screen.getByText("Entregue")).toBeInTheDocument();
    expect(screen.getByText("Devolvida ao cliente")).toBeInTheDocument();
  });
});

describe("a gorjeta em dinheiro no caixa", () => {
  it("aparece em linha própria, e sem movimento não aparece", async () => {
    mocks.respostas.brizu_gorjetas_do_caixa = ok({ entrou_cents: 1500, saiu_cents: 500 });
    abrir(<GorjetasNoCaixa sessao="s1" />);
    expect(await screen.findByText(/entraram R\$\s15,00 e saíram R\$\s5,00/)).toBeInTheDocument();
    cleanup();
    mocks.respostas.brizu_gorjetas_do_caixa = ok({ entrou_cents: 0, saiu_cents: 0 });
    const r = abrir(<GorjetasNoCaixa sessao="s2" />);
    await waitFor(() => expect(pedidos("brizu_gorjetas_do_caixa")).toHaveLength(2));
    expect(r.container).toBeEmptyDOMElement();
  });
});

describe("a gorjeta na comanda fechada", () => {
  const gorjeta = { id: "g1", nome: "Ana Prova", centavos: 1000, forma: "pix", devolvida: false };
  it("a recepção vê, sem devolver; a dona devolve sabendo quem paga", async () => {
    abrir(
      <GorjetasDaComanda
        gorjetas={[{ ...gorjeta, entregue: null }]}
        podeDevolver={false}
        aoMudar={() => {}}
      />,
    );
    expect(screen.getByText("Ana Prova")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
    mocks.respostas.brizu_devolver_gorjeta = ok({ ok: true });
    const mudou = vi.fn();
    abrir(
      <GorjetasDaComanda
        gorjetas={[{ ...gorjeta, entregue: true }]}
        podeDevolver
        aoMudar={mudou}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Devolver ao cliente a gorjeta de Ana Prova" }),
    );
    expect(await screen.findByText(/sai do estabelecimento/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "PIX" }));
    fireEvent.click(screen.getByRole("button", { name: /Registrar devolução/ }));
    await waitFor(() => expect(mudou).toHaveBeenCalled());
    expect(pedidos("brizu_devolver_gorjeta")[0].args).toEqual({ _gorjeta_id: "g1", _forma: "pix" });
  });
});

const PESSOAS = [
  ["barbearia", "cliente"],
  ["clinica", "paciente"],
  ["academia", "aluno"],
] as const;

it.each(PESSOAS)("a gorjeta devolvida usa a palavra do ramo (%s)", async (ramo, pessoa) => {
  abrir(
    <RamosDaTelaProvider value={[ramo]}>
      <GorjetasDaComanda
        gorjetas={[
          {
            id: "g1",
            nome: "Ana Prova",
            centavos: 1000,
            forma: "pix",
            devolvida: false,
            entregue: true,
          },
          {
            id: "g2",
            nome: "Bia Prova",
            centavos: 500,
            forma: "pix",
            devolvida: true,
            entregue: true,
          },
        ]}
        podeDevolver
        aoMudar={() => {}}
      />
    </RamosDaTelaProvider>,
  );
  expect(screen.getByText(`Devolvida ao ${pessoa}`)).toBeInTheDocument();
  fireEvent.click(
    screen.getByRole("button", { name: `Devolver ao ${pessoa} a gorjeta de Ana Prova` }),
  );
  expect(await screen.findByText(`Devolver a gorjeta ao ${pessoa}?`)).toBeInTheDocument();
  cleanup();
  mocks.respostas.brizu_minhas_gorjetas = ok({
    a_receber_cents: 0,
    gorjetas: [
      {
        id: "c",
        valor_cents: 300,
        registrada_em: "2026-12-18T15:00:00Z",
        entregue_em: null,
        devolvida: true,
      },
    ],
  });
  abrir(
    <RamosDaTelaProvider value={[ramo]}>
      <MinhasGorjetas loja="loja" fuso="America/Sao_Paulo" />
    </RamosDaTelaProvider>,
  );
  expect(await screen.findByText(`Devolvida ao ${pessoa}`)).toBeInTheDocument();
});
