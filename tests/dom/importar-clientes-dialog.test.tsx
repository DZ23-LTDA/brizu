import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), baixar: vi.fn(), sucesso: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: mocks.rpc } }));
vi.mock("@/lib/comum/csv", async (original) => ({
  ...(await original<typeof import("@/lib/comum/csv")>()),
  baixarCsv: mocks.baixar,
}));
vi.mock("sonner", () => ({ toast: { success: mocks.sucesso, error: vi.fn() } }));

import { ImportarClientesDialog } from "@/components/admin/importar-clientes-dialog";
import { AVISO_PRAZO_DO_DESFAZER } from "@/lib/clientes/importar-clientes";

type Resposta = { data: unknown; error: unknown };
let respostas: Record<string, Resposta>;
const onMudou = vi.fn();

const nova = (linha: number) => ({ linha, situacao: "nova", motivo: null, repete: null });
const CSV = "Nome;Telefone\nAna;11987654321\nBia;123\nCaio;11987654321\n";
const CONFERIDAS = [
  nova(2),
  { linha: 3, situacao: "erro", motivo: "telefone_invalido", repete: null },
  { linha: 4, situacao: "repetida", motivo: null, repete: 2 },
];

function abrir() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ImportarClientesDialog shopId="loja" fuso="America/Sao_Paulo" onMudou={onMudou} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Importar" }));
}
const escolher = (texto: string, nome = "clientes.csv") =>
  fireEvent.change(screen.getByLabelText("Planilha"), {
    target: { files: [new File([texto], nome)] },
  });
const chamadas = (nome: string) => mocks.rpc.mock.calls.filter((c) => c[0] === nome);

beforeEach(() => {
  respostas = {
    brizu_conferir_importacao_de_clientes: { data: CONFERIDAS, error: null },
    brizu_importar_clientes: { data: { criadas: 1, ja_feita: false }, error: null },
    brizu_desfazer_importacao_de_clientes: { data: { apagadas: 1, mantidas: 2 }, error: null },
    brizu_importacoes_de_clientes: { data: [], error: null },
  };
  mocks.baixar.mockReset();
  mocks.sucesso.mockReset();
  onMudou.mockReset();
  mocks.rpc.mockReset().mockImplementation(async (nome: string) => respostas[nome]);
});
afterEach(cleanup);

describe("importar clientes", () => {
  it("mostra a prévia com o motivo de cada linha e só grava depois da declaração", async () => {
    abrir();
    escolher(CSV);
    expect(
      await screen.findByText("1 cliente para cadastrar, 2 linhas ficam de fora"),
    ).toBeTruthy();
    const deFora = screen.getByRole("list", { name: "Linhas que ficam de fora" });
    expect(within(deFora).getByText(/Use um telefone do Brasil com DDD/)).toBeTruthy();
    expect(within(deFora).getByText(/Mesmo telefone da linha 2/)).toBeTruthy();

    const botao = screen.getByRole("button", { name: "Importar 1 cliente" });
    expect((botao as HTMLButtonElement).disabled).toBe(true);
    expect(chamadas("brizu_importar_clientes")).toHaveLength(0);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(botao);
    expect(await screen.findByText("1 cliente cadastrado")).toBeTruthy();
    expect(onMudou).toHaveBeenCalledTimes(1);
    expect(chamadas("brizu_importar_clientes")[0]![1]).toMatchObject({
      _shop_id: "loja",
      _declaracao: "2026-12-27",
      _linhas: [{ linha: 2, nome: "Ana" }, { linha: 3 }, { linha: 4 }],
    });
  });

  it("se a gravação falhar, tentar de novo usa a mesma chave: ninguém entra duas vezes", async () => {
    respostas.brizu_importar_clientes = { data: null, error: { message: "Failed to fetch" } };
    abrir();
    escolher(CSV);
    fireEvent.click(await screen.findByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Importar 1 cliente" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Sem conexão");
    fireEvent.click(screen.getByRole("button", { name: "Importar 1 cliente" }));
    await waitFor(() => expect(chamadas("brizu_importar_clientes")).toHaveLength(2));
    const [a, b] = chamadas("brizu_importar_clientes");
    expect(a![1]._chave).toBe(b![1]._chave);
    expect(a![1]._chave).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("repetir um envio que já foi desfeito não mostra sucesso", async () => {
    respostas.brizu_importar_clientes = {
      data: null,
      error: { code: "P0001", message: "importacao_desfeita" },
    };
    abrir();
    escolher(CSV);
    fireEvent.click(await screen.findByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Importar 1 cliente" }));
    expect((await screen.findByRole("alert")).textContent).toContain("já foi desfeita");
    expect(screen.queryByText(/cadastrado/)).toBeNull();
  });

  it("títulos desconhecidos: a pessoa escolhe as colunas antes de conferir", async () => {
    abrir();
    escolher("Freguês;Contato\nAna;11987654321x\n");
    expect(await screen.findByText(/Escolha as colunas do nome e do telefone/)).toBeTruthy();
    expect(chamadas("brizu_conferir_importacao_de_clientes")).toHaveLength(0);
    respostas.brizu_conferir_importacao_de_clientes = { data: [nova(2)], error: null };
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText("Telefone"), { target: { value: "1" } });
    expect(await screen.findByText("1 cliente para cadastrar")).toBeTruthy();
  });

  it("nenhum cliente novo: não oferece importar", async () => {
    respostas.brizu_conferir_importacao_de_clientes = {
      data: [{ linha: 2, situacao: "ja_cadastrada", motivo: null, repete: null }],
      error: null,
    };
    abrir();
    escolher("Nome;Telefone\nAna;11987654321\n");
    expect(await screen.findByText("Nenhum cliente novo, 1 linha fica de fora")).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /Importar \d/ })).toBeNull();
  });

  it("baixa o modelo e as linhas de fora, sem deixar fórmula virar fórmula", async () => {
    abrir();
    fireEvent.click(screen.getByRole("button", { name: "Baixar um modelo para preencher" }));
    expect(mocks.baixar.mock.calls[0]![1]).toContain("Nome;Telefone;E-mail;Aniversário");
    escolher(CSV.replace("Bia", "=1+1"));
    fireEvent.click(await screen.findByRole("button", { name: "Baixar as linhas de fora" }));
    expect(mocks.baixar.mock.calls[1]![1]).toContain(
      "3;Use um telefone do Brasil com DDD.;'=1+1;123",
    );
  });

  it("plano vencido, falta de permissão e arquivo errado viram aviso", async () => {
    respostas.brizu_conferir_importacao_de_clientes = {
      data: null,
      error: { code: "42501", message: "shop_is_read_only" },
    };
    abrir();
    escolher(CSV);
    expect((await screen.findByRole("alert")).textContent).toContain("plano");
    escolher("x", "clientes.pdf");
    expect(await screen.findByText(/Escolha um arquivo do Excel/)).toBeTruthy();
  });

  it("desfazer pede confirmação e conta quem ficou", async () => {
    respostas.brizu_importacoes_de_clientes = {
      data: [
        {
          id: "i1",
          quando: "2026-12-26T02:05:00+00:00",
          quem: "Gestão Teste",
          criadas: 3,
          desfeita_em: null,
          apagadas: null,
          pode_desfazer: true,
        },
      ],
      error: null,
    };
    abrir();
    expect((await screen.findByText(/Gestão Teste/)).textContent).toBe(
      "25/12/2026 às 23:05, Gestão Teste: 3 clientes",
    );
    fireEvent.click(screen.getByRole("button", { name: /Desfazer a importação/ }));
    expect(chamadas("brizu_desfazer_importacao_de_clientes")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Apagar os clientes importados" }));
    await waitFor(() =>
      expect(mocks.sucesso).toHaveBeenCalledWith(
        "1 cliente apagado. 2 clientes ficaram, por já ter uso, alteração ou conta.",
      ),
    );
    expect(onMudou).toHaveBeenCalled();
  });

  it("passados 30 dias, explica por que não desfaz", async () => {
    respostas.brizu_importacoes_de_clientes = {
      data: [
        {
          id: "i1",
          quando: "2026-12-26T02:05:00+00:00",
          quem: null,
          criadas: 1,
          desfeita_em: null,
          apagadas: null,
          pode_desfazer: true,
        },
      ],
      error: null,
    };
    respostas.brizu_desfazer_importacao_de_clientes = {
      data: null,
      error: { code: "P0001", message: "prazo_do_desfazer" },
    };
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: /Desfazer a importação/ }));
    fireEvent.click(screen.getByRole("button", { name: "Apagar os clientes importados" }));
    expect((await screen.findByRole("alert")).textContent).toBe(AVISO_PRAZO_DO_DESFAZER);
  });
});
