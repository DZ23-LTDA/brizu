import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  baixar: vi.fn(),
  sair: vi.fn(),
  navegar: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: mocks.rpc, auth: { signOut: mocks.sair } },
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => mocks.navegar,
}));
vi.mock("@/lib/comum/csv", async (original) => ({
  ...(await original<typeof import("@/lib/comum/csv")>()),
  baixarCsv: mocks.baixar,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { ExportarParaOContadorDialog } from "@/components/admin/exportar-para-o-contador-dialog";

const CHEIO = {
  lancamentos: [
    {
      dia: "2026-10-02",
      tipo: "receita",
      categoria: "Serviços",
      descricao: null,
      forma: "pix",
      centavos: 10000,
      cheio: 10000,
      desconto: 0,
      atendimento: "aaaa1111",
      comanda: null,
    },
    {
      dia: "2026-10-03",
      tipo: "devolucao",
      categoria: "Devoluções",
      descricao: null,
      forma: "online",
      centavos: 3000,
      cheio: 3000,
      desconto: 0,
      atendimento: "aaaa1111",
      comanda: null,
    },
  ],
  comissoes: [
    {
      dia: "2026-10-02",
      profissional: "Bia",
      centavos: 4000,
      paga: false,
      paga_em: null,
      atendimento: "aaaa1111",
    },
  ],
  comissoes_pagas: [
    { dia: "2026-10-04", profissional: "Bia", bruto: 2000, devolvido: 0, liquido: 2000 },
  ],
  totais: {
    receitas_centavos: 10000,
    despesas_centavos: 3000,
    devolucoes_centavos: 3000,
    comissoes_centavos: 4000,
    comissoes_pagas_centavos: 2000,
    descontos_dados_centavos: 0,
  },
};
const VAZIO = {
  lancamentos: [],
  comissoes: [],
  comissoes_pagas: [],
  totais: {
    receitas_centavos: 0,
    despesas_centavos: 0,
    devolucoes_centavos: 0,
    comissoes_centavos: 0,
    comissoes_pagas_centavos: 0,
    descontos_dados_centavos: 0,
  },
};
let exportar: { data: unknown; error: unknown };
let feitas: { data: unknown; error: unknown };
let ajustes: { data: unknown; error: unknown };

const COM_AJUSTES = {
  periodos: [
    {
      de: "2026-09-01",
      ate: "2026-09-30",
      baixado_em: "2026-10-05T12:00:00+00:00",
      comparavel: true,
      ajustes: [
        {
          origem: "livro",
          codigo: "aaaa1111",
          dia: "2026-09-30",
          tipo: "receita",
          forma: "pix",
          centavos: -10000,
          motivo: "saiu",
          dia_novo: null,
        },
        {
          origem: "livro",
          codigo: "bbbb2222",
          dia: "2026-09-10",
          tipo: "receita",
          forma: "cash",
          centavos: 1500,
          motivo: "corrigido",
          dia_novo: null,
        },
      ],
      totais_ajustes: {
        receitas_centavos: -8500,
        despesas_centavos: 0,
        comissoes_centavos: 0,
        comissoes_pagas_centavos: 0,
      },
    },
    {
      de: "2026-08-01",
      ate: "2026-08-31",
      baixado_em: "2026-09-02T12:00:00+00:00",
      comparavel: false,
      ajustes: [],
      totais_ajustes: null,
    },
  ],
};

function abrir() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ExportarParaOContadorDialog shopId="loja" fuso="America/Sao_Paulo" />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Exportar para o contador" }));
}
const baixar = () => fireEvent.click(screen.getByRole("button", { name: "Baixar arquivo" }));
const pedidos = () =>
  mocks.rpc.mock.calls.filter(([nome]) => nome === "brizu_exportar_para_o_contador");

beforeEach(() => {
  // 30/11 às 23h em São Paulo; em UTC já é dezembro
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T02:00:00Z") });
  exportar = { data: CHEIO, error: null };
  feitas = { data: [], error: null };
  ajustes = { data: { periodos: [] }, error: null };
  mocks.baixar.mockReset();
  mocks.navegar.mockReset().mockResolvedValue(undefined);
  mocks.sair.mockReset().mockResolvedValue({ error: null });
  mocks.rpc
    .mockReset()
    .mockImplementation(async (nome: string) =>
      nome === "brizu_exportar_para_o_contador"
        ? exportar
        : nome === "brizu_ajustes_do_contador"
          ? ajustes
          : feitas,
    );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("exportar para o contador", () => {
  it("abrir não exporta; o botão pede o mês passado do estabelecimento e mostra os totais", async () => {
    abrir();
    expect(await screen.findByText("Ninguém exportou para o contador ainda.")).toBeTruthy();
    expect(pedidos()).toHaveLength(0);
    baixar();
    const totais = await screen.findByRole("status", { name: "Totais do arquivo" });
    expect(pedidos()[0]![1]).toEqual({ _shop_id: "loja", _de: "2026-10-01", _ate: "2026-10-31" });
    expect(mocks.baixar.mock.calls[0]![0]).toBe("contador-2026-10-01-a-2026-10-31.csv");
    expect(totais.textContent?.replace(/\s/g, " ")).toBe(
      "Arquivo de 01/10/2026 a 31/10/2026ReceitasR$ 100,00Devoluções e contestaçõesR$ 30,00DespesasR$ 0,00Resultado (antes das comissões)R$ 70,00Comissões lançadas (competência)R$ 40,00Comissões pagas (despesa)R$ 20,00",
    );
  });

  it("outro período: usa as datas digitadas e recusa as invertidas sem pedir ao banco", async () => {
    abrir();
    fireEvent.click(screen.getByRole("radio", { name: "Outro período" }));
    fireEvent.change(screen.getByLabelText("De"), { target: { value: "2026-12-10" } });
    baixar();
    expect((await screen.findByRole("alert")).textContent).toMatch(/antes do fim/);
    expect(pedidos()).toHaveLength(0);
    fireEvent.change(screen.getByLabelText("De"), { target: { value: "2026-09-01" } });
    expect(screen.queryByRole("alert")).toBeNull();
    baixar();
    await waitFor(() => expect(mocks.baixar).toHaveBeenCalledTimes(1));
    expect(pedidos()[0]![1]).toMatchObject({ _de: "2026-09-01", _ate: "2026-10-31" });
  });

  it("período vazio e falha avisam e não baixam arquivo", async () => {
    exportar = { data: VAZIO, error: null };
    abrir();
    baixar();
    expect((await screen.findByRole("alert")).textContent).toMatch(/Escolha outras datas/);
    exportar = { data: null, error: { code: "XX000", message: "registro indisponível" } };
    baixar();
    await waitFor(() => expect(screen.getByRole("alert").textContent).not.toMatch(/outras datas/));
    expect(mocks.baixar).not.toHaveBeenCalled();
  });

  it("login antigo: sai só deste aparelho e volta ao Financeiro", async () => {
    exportar = { data: null, error: { code: "P0001", message: "LOGIN_RECENTE_NECESSARIO" } };
    abrir();
    baixar();
    fireEvent.click(await screen.findByRole("button", { name: "Entrar de novo" }));
    await waitFor(() =>
      expect(mocks.navegar).toHaveBeenCalledWith({
        to: "/login",
        search: { redirect: "/admin/financeiro" },
      }),
    );
    expect(mocks.sair).toHaveBeenCalledWith({ scope: "local" });
    expect(mocks.baixar).not.toHaveBeenCalled();
  });

  it("mostra quem exportou, quando e qual período", async () => {
    feitas = {
      data: [
        {
          id: "1",
          quando: "2026-11-26T02:05:00+00:00",
          quem: "Sócia Teste",
          de: "2026-10-01",
          ate: "2026-10-31",
          quantidade: 1506,
        },
      ],
      error: null,
    };
    abrir();
    expect((await screen.findByText(/Sócia Teste/)).textContent).toBe(
      "25/11/2026 às 23:05, Sócia Teste: 01/10/2026 a 31/10/2026, 1.506 linhas",
    );
  });
});

describe("ajustes de períodos já enviados", () => {
  it("lista os períodos que mudaram, com o motivo, o lançamento e o botão baixar de novo", async () => {
    ajustes = { data: COM_AJUSTES, error: null };
    abrir();
    expect(await screen.findByText(/Saiu do período.*aaaa1111.*30\/09\/2026/)).toBeTruthy();
    expect(screen.getByText(/Valor corrigido.*bbbb2222.*10\/09\/2026/)).toBeTruthy();
    expect(screen.getByText("01/09/2026 a 30/09/2026")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Baixar de novo" }).length).toBe(2);
  });

  it("período baixado antes do recurso: não dá para comparar", async () => {
    ajustes = { data: COM_AJUSTES, error: null };
    abrir();
    expect(await screen.findByText(/Não dá para comparar/)).toBeTruthy();
  });

  it("nenhum período enviado mudou", async () => {
    abrir();
    expect(await screen.findByText("Nenhum período enviado mudou.")).toBeTruthy();
  });

  it("baixar de novo reexporta aquele período e baixa o CSV", async () => {
    ajustes = { data: COM_AJUSTES, error: null };
    abrir();
    await screen.findByText("01/09/2026 a 30/09/2026");
    fireEvent.click(screen.getAllByRole("button", { name: "Baixar de novo" })[0]!);
    await waitFor(() => expect(mocks.baixar).toHaveBeenCalledTimes(1));
    expect(pedidos()[0]![1]).toEqual({ _shop_id: "loja", _de: "2026-09-01", _ate: "2026-09-30" });
    expect(mocks.baixar.mock.calls[0]![0]).toBe("contador-2026-09-01-a-2026-09-30.csv");
  });

  it("baixar de novo sem login recente: não baixa arquivo e explica o que fazer", async () => {
    ajustes = { data: COM_AJUSTES, error: null };
    exportar = { data: null, error: { code: "P0001", message: "LOGIN_RECENTE_NECESSARIO" } };
    abrir();
    await screen.findByText("01/09/2026 a 30/09/2026");
    fireEvent.click(screen.getAllByRole("button", { name: "Baixar de novo" })[0]!);
    // explica o que fazer, sem baixar nada
    expect(
      await screen.findByText(/Por segurança, exportar pede que você tenha entrado há pouco/),
    ).toBeTruthy();
    expect(mocks.baixar).not.toHaveBeenCalled();
    // e o "Entrar de novo" leva ao login mantendo o Financeiro
    fireEvent.click(screen.getByRole("button", { name: "Entrar de novo" }));
    await waitFor(() =>
      expect(mocks.navegar).toHaveBeenCalledWith({
        to: "/login",
        search: { redirect: "/admin/financeiro" },
      }),
    );
    expect(mocks.sair).toHaveBeenCalledWith({ scope: "local" });
    expect(mocks.baixar).not.toHaveBeenCalled();
  });
});
