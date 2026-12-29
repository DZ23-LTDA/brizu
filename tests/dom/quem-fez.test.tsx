import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

// O serviço incluído na comanda diz quem fez, e a comissão nasce ao fechar (migração 20261124003558).

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), equipe: vi.fn(), erro: vi.fn(), ok: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => {
  const q = { select: () => q, eq: () => q, order: () => mocks.equipe() };
  return { supabase: { rpc: mocks.rpc, from: () => q } };
});
vi.mock("sonner", () => ({ toast: { success: mocks.ok, error: mocks.erro } }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
// Select do Radix vira <select> nativo (o jsdom não abre o popover)
vi.mock("@/components/ui/select", () => {
  type Props = Record<string, unknown> & { children?: ReactNode };
  const SelectItem = () => null;
  const SelectTrigger = () => null;
  const achar = (filhos: ReactNode, tipo: unknown): ReactElement<Props>[] =>
    Children.toArray(filhos)
      .filter((f): f is ReactElement<Props> => isValidElement(f))
      .flatMap((f) => (f.type === tipo ? [f] : achar(f.props.children, tipo)));
  const Select = ({
    value,
    onValueChange,
    disabled,
    children,
  }: Props & { value: string; onValueChange: (v: string) => void; disabled?: boolean }) => (
    <select
      value={value}
      disabled={disabled}
      aria-label={achar(children, SelectTrigger)[0]?.props["aria-label"] as string | undefined}
      onChange={(e) => onValueChange(e.target.value)}
    >
      <option value="">--</option>
      {achar(children, SelectItem).map((o) => (
        <option key={o.props.value as string} value={o.props.value as string}>
          {o.props.children}
        </option>
      ))}
    </select>
  );
  const Passa = ({ children }: Props) => <>{children}</>;
  return { Select, SelectItem, SelectTrigger, SelectContent: Passa, SelectValue: () => null };
});

import { QuemFez } from "@/components/comandas/quem-fez";
import { ServicosSemQuemFez } from "@/components/comissoes/servicos-sem-quem-fez";
import {
  pedeQuemFez,
  quantosSemQuemFez,
  repeteOAgendado,
  type ServicoDaComanda,
} from "@/lib/financeiro/quem-fez";

const item = (mudar: Partial<ServicoDaComanda> = {}): ServicoDaComanda => ({
  id: "i1",
  kind: "service",
  service_id: "barba",
  incluido_por: "recepcao",
  professional_id: null,
  ...mudar,
});
const ANA = { id: "ana", name: "Ana", active: true };
const BIA = { id: "bia", name: "Bia", active: true };
const SAIU = { id: "caio", name: "Caio", active: false };
const comCliente = (filho: ReactNode) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {filho}
    </QueryClientProvider>,
  );
const mudou = vi.fn();
const mostrar = (mudar: Partial<Parameters<typeof QuemFez>[0]> = {}) =>
  comCliente(
    <QuemFez
      shopId="loja-a"
      item={item()}
      nome="Barba"
      sugerido="ana"
      aberta
      repetido={false}
      onMudou={mudou}
      {...mudar}
    />,
  );
const equipe = (...quem: unknown[]) => mocks.equipe.mockResolvedValue({ data: quem, error: null });
const responde = (data: unknown) => mocks.rpc.mockResolvedValue({ data, error: null });

afterEach(() => {
  cleanup();
  for (const m of [mocks.rpc, mocks.equipe, mocks.erro, mocks.ok, mudou]) m.mockReset();
});

describe("qual serviço pede quem fez", () => {
  const doAgendamento = item({ id: "i0", service_id: "corte", incluido_por: null });

  it("só o serviço que a equipe incluiu: nem o do agendamento, nem o produto", () => {
    expect(pedeQuemFez(item())).toBe(true);
    expect(pedeQuemFez(doAgendamento)).toBe(false);
    expect(pedeQuemFez(item({ kind: "product" }))).toBe(false);
    expect(
      quantosSemQuemFez([doAgendamento, item(), item({ id: "i2", professional_id: "ana" })]),
    ).toBe(1);
  });

  it("aponta o incluído igual ao do agendamento, e só ele", () => {
    const igual = item({ service_id: "corte" });
    expect(repeteOAgendado(igual, [doAgendamento, igual])).toBe(true);
    expect(repeteOAgendado(doAgendamento, [doAgendamento, igual])).toBe(false);
    expect(repeteOAgendado(item(), [doAgendamento, item()])).toBe(false);
    // dois incluídos iguais não vieram do agendamento: podem ser dois serviços mesmo
    expect(repeteOAgendado(igual, [igual, item({ id: "i3", service_id: "corte" })])).toBe(false);
    // o avulso, sem serviço do cadastro, não se compara
    const avulso = item({ service_id: null });
    expect(repeteOAgendado(avulso, [{ ...avulso, incluido_por: null }, avulso])).toBe(false);
  });
});

describe("quem fez, na comanda", () => {
  it("sugere o profissional da comanda, e só grava quando a pessoa confirma", async () => {
    equipe(ANA, BIA, SAIU);
    responde({ ok: true });
    mostrar();
    const botao = await screen.findByRole("button", { name: "Barba: foi Ana" });
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(screen.queryByText("Caio")).toBeNull();
    fireEvent.click(botao);
    await waitFor(() => expect(mudou).toHaveBeenCalledOnce());
    expect(mocks.rpc).toHaveBeenCalledWith("brizu_marcar_quem_fez", {
      _item_id: "i1",
      _professional_id: "ana",
    });
  });

  it("não sugere quem saiu; já marcado, deixa trocar e apagar", async () => {
    equipe(ANA, BIA, SAIU);
    responde({ ok: true });
    mostrar({ item: item({ professional_id: "ana" }), sugerido: "caio" });
    const campo = await screen.findByRole("combobox", { name: "Quem fez Barba" });
    await waitFor(() => expect(campo).toBeEnabled());
    expect(screen.queryByRole("button", { name: /foi/ })).toBeNull();
    fireEvent.change(campo, { target: { value: "ninguem" } });
    await waitFor(() =>
      expect(mocks.rpc).toHaveBeenCalledWith("brizu_marcar_quem_fez", {
        _item_id: "i1",
        _professional_id: null,
      }),
    );
  });

  it("a recusa do banco vira frase, e nada parece gravado", async () => {
    equipe(ANA);
    responde({ ok: false, code: "COMANDA_FECHADA" });
    mostrar();
    fireEvent.click(await screen.findByRole("button", { name: "Barba: foi Ana" }));
    await waitFor(() =>
      expect(mocks.erro).toHaveBeenCalledWith("Esta comanda já não está aberta. Atualize a tela."),
    );
    expect(mudou).not.toHaveBeenCalled();
  });

  it("avisa do serviço repetido, sem falar em percentual nem valor", async () => {
    equipe(ANA);
    mostrar({ repetido: true });
    expect(screen.queryByRole("status")).toHaveTextContent(
      /já veio do agendamento.*remova este.*a comissão sairia duas vezes/,
    );
    expect(document.body.textContent).not.toMatch(/%|R\$/);
  });

  it("fechada, só diz quem fez, também quem já saiu", async () => {
    equipe(ANA, SAIU);
    mostrar({ aberta: false, item: item({ professional_id: "caio" }) });
    expect(await screen.findByText("Feito por Caio")).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("sem ler a equipe, diz e deixa tentar de novo", async () => {
    mocks.equipe.mockResolvedValue({ data: null, error: new Error("rede") });
    mostrar();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Não foi possível ver os profissionais.",
    );
    equipe(ANA);
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByRole("button", { name: "Barba: foi Ana" })).toBeInTheDocument();
  });
});

describe("dizer depois, em Comissões", () => {
  const LISTA = {
    total: 60,
    itens: [
      {
        id: "i9",
        comanda_id: "abcdef12-0000",
        nome: "Barba",
        base_centavos: 5000,
        dia: "20/12/2026",
      },
    ],
  };
  const abrir = async (resposta: unknown) => {
    equipe(ANA, SAIU);
    mocks.rpc.mockImplementation((nome: string) =>
      Promise.resolve({
        data: nome === "brizu_servicos_sem_quem_fez" ? LISTA : resposta,
        error: null,
      }),
    );
    render(<ServicosSemQuemFez loja="loja-a" onMudou={mudou} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Dizer quem fez Barba, comanda #abcdef12" }),
    );
    const janela = await screen.findByRole("dialog", { name: "Quem fez Barba?" });
    const criar = within(janela).getByRole("button", { name: "Criar comissão" });
    expect(criar).toBeDisabled();
    await within(janela).findByRole("option", { name: "Ana" });
    expect(within(janela).queryByRole("option", { name: "Caio" })).toBeNull();
    fireEvent.change(within(janela).getByRole("combobox"), { target: { value: "ana" } });
    fireEvent.click(criar);
    return janela;
  };

  it("cria a comissão de quem a dona disser e relê", async () => {
    await abrir({ ok: true });
    await waitFor(() => expect(mudou).toHaveBeenCalledOnce());
    expect(mocks.rpc).toHaveBeenCalledWith("brizu_dizer_quem_fez", {
      _item_id: "i9",
      _professional_id: "ana",
    });
    expect(screen.getByText(/Mostrando os 1 mais novos de 60/)).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("sem percentual, diz por quê e continua aberta", async () => {
    const janela = await abrir({ ok: false, code: "SEM_PERCENTUAL" });
    expect(await within(janela).findByRole("alert")).toHaveTextContent(/^Nada foi criado/);
    expect(mudou).not.toHaveBeenCalled();
  });

  it("sem nenhum, não ocupa a tela", async () => {
    responde({ total: 0, itens: [] });
    const { container } = render(<ServicosSemQuemFez loja="loja-a" onMudou={mudou} />);
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
