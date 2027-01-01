// Clube de assinatura (20261124003486): quem vê o quê em /admin/clubes, o mesmo pedido depois de uma resposta perdida, e o
// que o cliente vê em /app/pacotes.
import { RamosDaTelaProvider } from "@/hooks/use-texto-do-ramo";
import { textoDoRamo } from "@/lib/loja/ramos";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  comoPagou,
  type Assinante,
  type BeneficioDoClube,
  type ClubesDoEstabelecimento,
  type MeuClube,
} from "@/lib/financeiro/clube";

type Resposta = { data: unknown; error: unknown };
const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  shop: { id: "loja-a" } as null | { id: string },
  pedidos: [] as Array<{ nome: string; args: Record<string, unknown> }>,
  gravados: [] as unknown[],
  responder: {} as Record<string, () => unknown>,
  beneficiosDoPlano: [] as BeneficioDoClube[],
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return opcoes;
  },
}));
vi.mock("@/hooks/use-active-shop", () => ({ useActiveShop: () => ({ shop: mocks.shop }) }));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn() } }));
vi.mock("@/hooks/use-busca-de-clientes", () => ({
  useBuscaDeClientes: () => ({
    termo: "",
    setTermo: vi.fn(),
    clientes: [{ id: "cli-1", name: "Bruna", phone: null }],
    buscando: false,
    lendo: false,
    erro: false,
    mais: false,
  }),
}));
vi.mock("@/integrations/supabase/client", () => {
  const servicos = {
    data: [
      { id: "corte", name: "Corte" },
      { id: "barba", name: "Barba" },
    ],
    error: null,
  };
  const leitura = { eq: () => leitura, order: async () => servicos };
  const gravacao = {
    eq: () => gravacao,
    select: async () => ({ data: [{ id: "p" }], error: null }),
  };
  return {
    supabase: {
      rpc: async (nome: string, args: Record<string, unknown>) => {
        mocks.pedidos.push({ nome, args });
        return mocks.responder[nome]!();
      },
      from: () => ({
        select: () => leitura,
        update: (valores: unknown) => {
          mocks.gravados.push(valores);
          return gravacao;
        },
      }),
    },
  };
});
vi.mock("@/components/admin/simple-crud", () => ({
  SimpleCrud: ({
    columns,
  }: {
    columns: { key: string; render?: (v: unknown, linha: object) => ReactNode }[];
  }) => {
    const linha = {
      id: "plano-1",
      name: "Clube prova",
      benefits: mocks.beneficiosDoPlano,
    };
    return <div>{columns.find((c) => c.key === "benefits")?.render?.(linha.benefits, linha)}</div>;
  },
}));
// Select do Radix vira <select> nativo com o id do gatilho (o jsdom não abre o popover)
vi.mock("@/components/ui/select", () => {
  type Props = { value?: string; id?: string; children?: ReactNode };
  const achar = (filhos: ReactNode, campo: "value" | "id"): ReactElement<Props>[] =>
    Children.toArray(filhos).flatMap((f) =>
      !isValidElement<Props>(f) ? [] : f.props[campo] ? [f] : achar(f.props.children, campo),
    );
  const Passa = ({ children }: Props) => <>{children}</>;
  return {
    Select: ({
      value,
      onValueChange,
      children,
    }: Props & { onValueChange: (v: string) => void }) => (
      <select
        id={achar(children, "id")[0]?.props.id}
        value={value}
        onChange={(e) => onValueChange(e.target.value)}
      >
        <option value="">Selecione</option>
        {achar(children, "value").map((o) => (
          <option key={o.props.value} value={o.props.value}>
            {o.props.children}
          </option>
        ))}
      </select>
    ),
    SelectItem: Passa,
    SelectContent: Passa,
    SelectTrigger: Passa,
    SelectValue: () => null,
  };
});

await import("@/routes/_authenticated/admin/clubes");
const Tela = mocks.componente as unknown as () => ReactNode;
const { MeusClubes } = await import("@/components/clube/meus-clubes");

const CORTE_2X: BeneficioDoClube = { service_id: "corte", servico: "Corte", quantidade: 2 };
const ok = (data: unknown): Resposta => ({ data, error: null });
const assinante = (extra: Partial<Assinante> = {}): Assinante => ({
  id: "clube-1",
  cliente: "Bruna",
  plano: "Clube prova",
  preco_centavos: 90_00,
  ciclo: "monthly",
  situacao: "em_dia",
  pago_ate: "2027-01-20",
  acaba_em: null,
  recebe_agora: true,
  devolvivel_centavos: 90_00,
  pagos: [{ forma: "pix", valor_centavos: 90_00 }],
  saldo: [{ servico: "Corte", quantidade: 2, usados: 1 }],
  ...extra,
});
const PLANO = {
  id: "plano-1",
  nome: "Clube prova",
  preco_centavos: 90_00,
  ciclo: "monthly" as const,
  beneficios: [CORTE_2X],
};
async function abrir(extra: Partial<ClubesDoEstabelecimento> = {}) {
  mocks.responder.brizu_clubes_do_estabelecimento = () =>
    ok({
      pode_receber: true,
      gestao: true,
      pode_devolver: true,
      planos: [PLANO],
      assinantes: [assinante()],
      ...extra,
    });
  render(<Tela />);
  await waitFor(() => expect(screen.queryByLabelText("Carregando o clube")).toBeNull());
}
const chamadas = (nome: string) => mocks.pedidos.filter((p) => p.nome === nome).map((p) => p.args);
const botao = (nome: string | RegExp) => screen.getByRole("button", { name: nome });
const escolher = (campo: string, value: string) =>
  fireEvent.change(screen.getByLabelText(campo), { target: { value } });

beforeEach(() => {
  // o jsdom não tem estes dois, e a lista de clientes (cmdk) os usa ao abrir
  Element.prototype.scrollIntoView ??= () => {};
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  sessionStorage.clear();
  mocks.shop = { id: "loja-a" };
  mocks.pedidos.length = 0;
  mocks.gravados.length = 0;
  mocks.responder = {};
  mocks.beneficiosDoPlano = [CORTE_2X];
  mocks.toast.success.mockReset();
  mocks.toast.error.mockReset();
});
afterEach(cleanup);

describe("/admin/clubes, por papel", () => {
  it("a recepção vê os assinantes e recebe, sem planos nem encerrar", async () => {
    await abrir({
      gestao: false,
      pode_devolver: false,
      assinantes: [assinante({ devolvivel_centavos: null })],
    });
    expect(screen.getByText("Bruna")).toBeTruthy();
    expect(screen.getByText("resta 1 de 2")).toBeTruthy();
    expect(botao("Recebi de Bruna")).toBeTruthy();
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.queryByRole("button", { name: /Encerrar/ })).toBeNull();
  });

  it("a gerência encerra só no fim do período", async () => {
    await abrir({ pode_devolver: false, assinantes: [assinante({ devolvivel_centavos: null })] });
    mocks.responder.brizu_encerrar_clube = () => ok({ ok: true, repetido: false });
    fireEvent.click(botao("Encerrar o clube de Bruna"));
    expect(screen.getAllByRole("radio")).toHaveLength(1);
    expect(screen.queryByLabelText("Devolver ao cliente (R$)")).toBeNull();
    fireEvent.click(botao("Encerrar"));
    await waitFor(() => expect(chamadas("brizu_encerrar_clube")).toHaveLength(1));
    expect(chamadas("brizu_encerrar_clube")[0]).toMatchObject({
      _agora: false,
      _devolver_cents: 0,
    });
  });

  it("com o plano do estabelecimento vencido, não recebe nem inclui, e encerrar continua", async () => {
    await abrir({ pode_receber: false });
    expect(screen.getByText(/O período já pago pelos clientes continua valendo/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Recebi de Bruna" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Incluir cliente" })).toBeNull();
    expect(botao("Encerrar o clube de Bruna")).toBeTruthy();
  });

  it("erro de leitura não vira lista vazia", async () => {
    mocks.responder.brizu_clubes_do_estabelecimento = () => ({ data: null, error: { code: "X" } });
    render(<Tela />);
    expect(await screen.findByText("Não foi possível carregar o clube.")).toBeTruthy();
    expect(screen.queryByText("Ninguém no clube ainda.")).toBeNull();
  });
});

describe("dinheiro", () => {
  it("resposta perdida: a segunda tentativa leva o mesmo pedido", async () => {
    await abrir();
    mocks.responder.brizu_receber_clube = () => ({ data: null, error: { message: "rede" } });
    fireEvent.click(botao("Recebi de Bruna"));
    escolher("Como o cliente pagou?", "pix");
    fireEvent.click(botao(/^Recebi R\$/));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledTimes(1));
    mocks.responder.brizu_receber_clube = () => ok({ ok: true, repetido: true });
    fireEvent.click(botao(/^Recebi R\$/));
    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledTimes(1));
    const [a, b] = chamadas("brizu_receber_clube");
    expect(b).toEqual(a);
    expect(a).toMatchObject({ _forma: "pix", _pago_ate: "2027-01-20" });
  });

  it("incluir: só com cliente, plano e forma; a recusa do banco aparece em português", async () => {
    await abrir({ assinantes: [assinante({ id: "outro", cliente: "Caio" })] });
    mocks.responder.brizu_incluir_no_clube = () => ok({ ok: false, code: "CAIXA_FECHADO" });
    fireEvent.click(botao("Incluir cliente"));
    const receber = () => botao(/^Recebi R\$/) as HTMLButtonElement;
    expect(receber().disabled).toBe(true);
    fireEvent.click(within(screen.getByRole("dialog")).getByText("Bruna"));
    escolher("Como o cliente pagou?", "cash");
    expect(receber().disabled).toBe(false);
    fireEvent.click(receber());
    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith(expect.stringMatching(/abra o caixa/)),
    );
    expect(chamadas("brizu_incluir_no_clube")[0]).toMatchObject({
      _client_id: "cli-1",
      _plan_id: "plano-1",
      _forma: "cash",
    });
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("devolver acima do pago não sai da tela; dentro dele, pede forma e motivo", async () => {
    await abrir();
    mocks.responder.brizu_encerrar_clube = () => ok({ ok: true, repetido: false });
    fireEvent.click(botao("Encerrar o clube de Bruna"));
    fireEvent.click(screen.getByRole("radio", { name: /^Agora/ }));
    const confirmar = () => botao(/^Encerrar/) as HTMLButtonElement;
    const digitar = (value: string) =>
      fireEvent.change(screen.getByLabelText("Devolver ao cliente (R$)"), { target: { value } });
    digitar("90,01");
    expect(screen.getByText(/No máximo/)).toBeTruthy();
    expect(confirmar().disabled).toBe(true);
    digitar("45,00");
    expect(confirmar().disabled).toBe(true);
    expect(screen.getByText("O cliente pagou em PIX.")).toBeTruthy();
    escolher("Como o dinheiro volta?", "pix");
    fireEvent.change(screen.getByLabelText("Motivo"), { target: { value: "mudou de cidade" } });
    fireEvent.click(confirmar());
    await waitFor(() => expect(chamadas("brizu_encerrar_clube")).toHaveLength(1));
    expect(chamadas("brizu_encerrar_clube")[0]).toMatchObject({
      _agora: true,
      _devolver_cents: 45_00,
      _forma: "pix",
      _motivo: "mudou de cidade",
    });
  });
});

describe("comoPagou", () => {
  it("com dois períodos pagos, diz quanto entrou em cada forma", () => {
    const texto = comoPagou(
      [
        { forma: "cash", valor_centavos: 90_00 },
        { forma: "pix", valor_centavos: 80_00 },
      ],
      textoDoRamo(null),
    );
    expect(texto.replace(/\s/g, " ")).toBe(
      "O cliente pagou R$ 90,00 em Dinheiro e R$ 80,00 em PIX.",
    );
  });
});

const PESSOAS = [
  ["barbearia", "cliente"],
  ["clinica", "paciente"],
  ["academia", "aluno"],
] as const;

it.each(PESSOAS)("o clube fala a palavra do ramo (%s)", async (ramo, pessoa) => {
  const Pessoa = pessoa[0]!.toUpperCase() + pessoa.slice(1);
  const tela = () =>
    render(
      <RamosDaTelaProvider value={[ramo]}>
        <Tela />
      </RamosDaTelaProvider>,
    );
  mocks.responder.brizu_clubes_do_estabelecimento = () =>
    ok({
      pode_receber: true,
      gestao: true,
      pode_devolver: true,
      planos: [PLANO],
      assinantes: [assinante()],
    });
  tela();
  expect(await screen.findByText(new RegExp(`^O ${pessoa} paga por período`))).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: `Incluir ${pessoa}` }));
  const incluir = within(await screen.findByRole("dialog"));
  expect(incluir.getByText(new RegExp(`receba com o ${pessoa} antes`))).toBeTruthy();
  expect(incluir.getAllByText(Pessoa).length).toBeGreaterThan(0);
  expect(incluir.getByLabelText(`Como o ${pessoa} pagou?`)).toBeTruthy();
});

describe("benefícios do plano", () => {
  it.each([
    { caso: "com benefício", beneficios: [CORTE_2X], visivel: "2 de Corte" },
    { caso: "sem benefício", beneficios: [], visivel: "Escolher serviços" },
  ])("o nome do botão traz o texto visível e o plano, $caso", async ({ beneficios, visivel }) => {
    mocks.beneficiosDoPlano = beneficios;
    await abrir({ assinantes: [] });
    expect(botao(`${visivel}: benefícios de Clube prova`).textContent).toBe(visivel);
  });

  it("grava serviço e quantidade; número inválido não sai da tela", async () => {
    await abrir({ assinantes: [] });
    fireEvent.click(botao("2 de Corte: benefícios de Clube prova"));
    const barba = await screen.findByLabelText("Barba");
    fireEvent.change(barba, { target: { value: "0" } });
    expect((botao("Salvar benefícios") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(barba, { target: { value: "1" } });
    fireEvent.click(botao("Salvar benefícios"));
    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalled());
    expect(mocks.gravados).toEqual([
      {
        benefits: [
          { service_id: "corte", quantidade: 2 },
          { service_id: "barba", quantidade: 1 },
        ],
      },
    ]);
  });
});

describe("meu clube, no app do cliente", () => {
  const meu: MeuClube = {
    ...assinante(),
    loja: "Studio Prova",
    loja_slug: "prova",
    situacao: "pausado",
  };

  it("mostra o que resta e o que fazer quando está pausado", async () => {
    mocks.responder.brizu_meus_clubes = () => ok([meu]);
    render(<MeusClubes />);
    expect(await screen.findByText("Clube prova")).toBeTruthy();
    expect(screen.getByText("resta 1 de 2")).toBeTruthy();
    expect(screen.getByText(/O benefício está pausado e volta com o pagamento/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("quem não participa não vê a seção; erro oferece tentar de novo", async () => {
    mocks.responder.brizu_meus_clubes = () => ok([]);
    const { container, unmount } = render(<MeusClubes />);
    await waitFor(() => expect(chamadas("brizu_meus_clubes")).toHaveLength(1));
    expect(container.textContent).toBe("");
    unmount();
    mocks.responder.brizu_meus_clubes = () => ({ data: null, error: { code: "X" } });
    render(<MeusClubes />);
    expect(await screen.findByText("Não foi possível carregar o seu clube.")).toBeTruthy();
  });
});
