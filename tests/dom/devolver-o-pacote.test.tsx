import { RamosDaTelaProvider } from "@/hooks/use-texto-do-ramo";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Devolver ao cliente o valor de um pacote (migração 20261124003519): a conta, quem pode e o que segura vêm do banco.

type Resposta = { data: unknown; error: null | { code?: string; message: string } };
const mocks = vi.hoisted(() => ({
  rpcs: [] as Array<{ nome: string; args: Record<string, unknown> }>,
  respostas: {} as Record<string, unknown>,
  sucesso: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: mocks.sucesso, error: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args: Record<string, unknown>) => {
      mocks.rpcs.push({ nome, args });
      return Promise.resolve(mocks.respostas[nome]);
    },
  },
}));
// Select do Radix vira <select> nativo (o jsdom não abre o popover)
vi.mock("@/components/ui/select", () => {
  const itens = (filhos: ReactNode): ReactElement[] =>
    Children.toArray(filhos).flatMap((f) => {
      if (!isValidElement<{ value?: string; children?: ReactNode }>(f)) return [];
      return f.props.value !== undefined
        ? [
            <option key={f.props.value} value={f.props.value}>
              {f.props.children}
            </option>,
          ]
        : itens(f.props.children);
    });
  const Passa = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Select: (p: { value: string; onValueChange: (v: string) => void; children: ReactNode }) => (
      <select value={p.value} onChange={(e) => p.onValueChange(e.target.value)}>
        <option value="">Selecionar…</option>
        {itens(p.children)}
      </select>
    ),
    SelectContent: Passa,
    SelectItem: Passa,
    SelectTrigger: Passa,
    SelectValue: () => null,
  };
});

const { DevolverOPacote } = await import("@/components/pacotes/devolver-o-pacote");

const CONTA = {
  pago_cents: 10000,
  usadas: 3,
  total: 10,
  usado_cents: 3000,
  faltas: 0,
  devolvido_cents: 0,
  sugerido_cents: 7000,
  saldo_cents: 10000,
  formas: [{ forma: "pix", resta_cents: 10000 }],
};
const le = (r: Record<string, unknown> = {}): Resposta => ({
  data: { pode_devolver: true, conta: CONTA, horarios: [], devolucoes: [], ...r },
  error: null,
});
const FEITA = {
  id: "dev-1",
  valor_cents: 7000,
  forma: "pix",
  motivo: "Sessões não usadas",
  feita_em: "2026-12-27T15:00:00Z",
  feita_por: "Bia",
  desfeita_em: null,
  desfeita_por: null,
  nao_desfaz: null,
};
const aoMudar = vi.fn();
const tela = (cancelado = false) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <DevolverOPacote
        pacoteId="pac-1"
        cancelado={cancelado}
        fuso="America/Sao_Paulo"
        aoMudar={aoMudar}
      />
    </QueryClientProvider>,
  );
const abrir = async () => {
  tela();
  fireEvent.click(await screen.findByRole("button", { name: "Devolver ao cliente" }));
};
const pedidos = () => mocks.rpcs.filter((r) => r.nome === "brizu_devolver_do_pacote");
const texto = () => document.body.textContent!.replace(/\s/g, " ");

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  mocks.rpcs = [];
  mocks.sucesso.mockReset();
  aoMudar.mockReset();
  mocks.respostas = {
    brizu_devolucoes_do_pacote: le(),
    brizu_devolver_do_pacote: { data: { ok: true }, error: null },
    brizu_desfazer_devolucao: { data: { ok: true }, error: null },
  };
});

describe("Devolver o valor do pacote", () => {
  it("abre com a conta e o sugerido, e devolve sem pedir motivo", async () => {
    await abrir();
    expect(texto()).toContain("Sessões usadas: 3 de 10");
    expect(texto()).toMatch(/Valor sugerido ?R\$ 70,00/);
    expect(texto()).toContain("Devolver cancela o pacote");
    fireEvent.click(screen.getByRole("button", { name: /^Devolver R\$\s70,00$/ }));
    await waitFor(() => expect(mocks.sucesso).toHaveBeenCalledTimes(1));
    expect(pedidos()[0]!.args).toMatchObject({
      _client_package_id: "pac-1",
      _valor_cents: 7000,
      _forma: "pix",
      _motivo: "",
    });
    expect(aoMudar).toHaveBeenCalled();
  });

  it("outro valor sem motivo não sai da tela; com motivo, sai", async () => {
    await abrir();
    fireEvent.change(screen.getByLabelText("Valor (R$)"), { target: { value: "90,00" } });
    fireEvent.click(screen.getByRole("button", { name: /^Devolver R\$/ }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/diferente do sugerido/);
    expect(pedidos()).toHaveLength(0);
    fireEvent.change(screen.getByLabelText("Motivo"), { target: { value: "cortesia" } });
    fireEvent.click(screen.getByRole("button", { name: /^Devolver R\$/ }));
    await waitFor(() => expect(pedidos()).toHaveLength(1));
    expect(pedidos()[0]!.args).toMatchObject({ _valor_cents: 9000, _motivo: "cortesia" });
  });

  it("horário marcado: diz qual e não oferece devolver", async () => {
    mocks.respostas.brizu_devolucoes_do_pacote = le({
      horarios: [{ id: "h1", inicio: "2027-01-20T12:00:00Z", servico: "Corte" }],
    });
    tela();
    expect(await screen.findByText(/Há um horário marcado com este pacote/)).toBeTruthy();
    expect(texto()).toContain("20/01/2027 às 09:00, Corte");
    expect(screen.queryByRole("button", { name: "Devolver ao cliente" })).toBeNull();
  });

  it("forma em que não entrou: o banco avisa, e a segunda confirmação vai com a ciência", async () => {
    mocks.respostas.brizu_devolver_do_pacote = {
      data: { ok: false, code: "FORMA_DIFERENTE", resta_cents: 0 },
      error: null,
    };
    await abrir();
    fireEvent.click(screen.getByRole("button", { name: /^Devolver R\$/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("deste pacote");
    fireEvent.click(screen.getByRole("button", { name: /mesmo assim$/ }));
    await waitFor(() => expect(pedidos()).toHaveLength(2));
    expect(pedidos()[1]!.args).toMatchObject({ _ciente: true });
  });

  it("sem resposta: repetir vai com a mesma chave; respondido, a próxima é outra", async () => {
    mocks.respostas.brizu_devolver_do_pacote = { data: null, error: { message: "rede" } };
    await abrir();
    const devolver = () => fireEvent.click(screen.getByRole("button", { name: /^Devolver R\$/ }));
    devolver();
    await screen.findByRole("alert");
    mocks.respostas.brizu_devolver_do_pacote = {
      data: { ok: false, code: "CAIXA_FECHADO" },
      error: null,
    };
    devolver();
    await screen.findByText(/O caixa está fechado/);
    devolver();
    await waitFor(() => expect(pedidos()).toHaveLength(3));
    const [a, b, c] = pedidos().map((p) => p.args._chave);
    expect(a).toBe(b);
    expect(c).not.toBe(b);
  });

  it("gestão que não devolve lê o que voltou, sem conta nem botão", async () => {
    mocks.respostas.brizu_devolucoes_do_pacote = le({
      pode_devolver: false,
      conta: null,
      devolucoes: [FEITA],
    });
    tela(true);
    expect(await screen.findByText("Sessões não usadas")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("desfazer avisa que o pacote volta, e a lista de pacotes relê", async () => {
    mocks.respostas.brizu_devolucoes_do_pacote = le({ devolucoes: [FEITA] });
    tela(true);
    fireEvent.click(await screen.findByRole("button", { name: /^Desfazer a devolução/ }));
    expect(await screen.findByText(/O pacote volta a ficar como estava antes/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Desfazer devolução" }));
    await waitFor(() => expect(aoMudar).toHaveBeenCalled());
  });

  it("com outra devolução de pé, desfazer uma não promete o pacote de volta", async () => {
    mocks.respostas.brizu_devolucoes_do_pacote = le({
      devolucoes: [FEITA, { ...FEITA, id: "dev-2", valor_cents: 1000 }],
    });
    tela(true);
    fireEvent.click((await screen.findAllByRole("button", { name: /^Desfazer a devolução/ }))[0]!);
    expect(await screen.findByText(/ele continua cancelado/)).toBeTruthy();
    expect(screen.queryByText(/volta a ficar como estava/)).toBeNull();
  });

  it("nada a devolver e nada devolvido: não aparece", async () => {
    mocks.respostas.brizu_devolucoes_do_pacote = le({ conta: { ...CONTA, saldo_cents: 0 } });
    tela();
    await waitFor(() => expect(mocks.rpcs).toHaveLength(1));
    expect(screen.queryByRole("region", { name: "Devoluções ao cliente" })).toBeNull();
  });
});

const PESSOAS = [
  ["barbearia", "cliente"],
  ["clinica", "paciente"],
  ["academia", "aluno"],
] as const;

it.each(PESSOAS)("o pacote usa a palavra do ramo (%s)", async (ramo, pessoa) => {
  mocks.respostas.brizu_devolucoes_do_pacote = le({ devolucoes: [{ ...FEITA, motivo: null }] });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RamosDaTelaProvider value={[ramo]}>
        <DevolverOPacote
          pacoteId="pac-1"
          cancelado={false}
          fuso="America/Sao_Paulo"
          aoMudar={aoMudar}
        />
      </RamosDaTelaProvider>
    </QueryClientProvider>,
  );
  expect(await screen.findByRole("button", { name: `Devolver ao ${pessoa}` })).toBeTruthy();
  expect(screen.getByRole("heading", { name: `Devoluções ao ${pessoa}` })).toBeTruthy();
  expect(screen.getByText(`Motivo removido a pedido do ${pessoa}`)).toBeTruthy();
});
