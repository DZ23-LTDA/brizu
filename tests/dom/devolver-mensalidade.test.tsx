import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MensalidadesDaLoja } from "@/lib/plataforma/devolucao-do-plano";

/** Item 1.210: a confirmação de quem devolve uma mensalidade, do jeito que a super administração a usa. */
const fns = vi.hoisted(() => ({ ler: vi.fn(), devolver: vi.fn(), navegar: vi.fn() }));

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => fns.navegar }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: <T,>(fn: T) => fn }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { signOut: vi.fn(async () => ({})) } },
}));
vi.mock("@/lib/plataforma/devolucao-do-plano.functions", () => ({
  mensalidadesDaLoja: fns.ler,
  devolverMensalidadeDaLoja: fns.devolver,
}));
vi.mock("@/components/ui/select", () => ({
  Select: ({ onValueChange }: { onValueChange: (v: string) => void }) => (
    <button type="button" onClick={() => onValueChange("loja-1")}>
      Escolher
    </button>
  ),
  SelectContent: () => null,
  SelectItem: () => null,
  SelectTrigger: () => null,
  SelectValue: () => null,
}));

const { DevolverMensalidade } = await import("@/components/platform/devolver-mensalidade");

const dados: MensalidadesDaLoja = {
  faturas: [
    {
      id: "in_2",
      pagaEm: "2026-12-10T12:00:00Z",
      inicio: "2026-12-10T12:00:00Z",
      fim: "2027-01-10T12:00:00Z",
      pagoCentavos: 9900,
      devolvidoCentavos: 0,
      meio: "card",
      atual: true,
      escolhas: ["encerrar", "fim_do_periodo", "manter"],
      bloqueio: null,
    },
    {
      id: "in_1",
      pagaEm: "2026-11-10T12:00:00Z",
      inicio: "2026-11-10T12:00:00Z",
      fim: "2026-12-10T12:00:00Z",
      pagoCentavos: 9900,
      devolvidoCentavos: 0,
      meio: "card",
      atual: false,
      escolhas: [],
      bloqueio: "Contestada no banco do cartão. Com contestação não dá para devolver por aqui.",
    },
  ],
  devolucoes: [
    {
      id: "d1",
      fatura: "in_1",
      valorCentavos: 1000,
      motivo: "cortesia",
      em: "2026-12-01T12:00:00Z",
      escolha: "manter",
      situacao: "falhou",
      oQueFazer: "Falta saldo na conta da plataforma na Stripe.",
    },
  ],
  pixDaWoovi: [],
  horariosFuturos: 7,
  incompleta: false,
};

beforeEach(() => {
  fns.ler.mockResolvedValue(dados);
  fns.devolver.mockReset();
});
afterEach(cleanup);

async function abrir() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <DevolverMensalidade lojas={[{ id: "loja-1", name: "Salão da Bia" }]} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Escolher" }));
}
async function abrirPedido() {
  await abrir();
  fireEvent.click(await screen.findByRole("button", { name: /Devolver a mensalidade paga em 10/ }));
  await screen.findByText("Devolver mensalidade de Salão da Bia");
}
const marcada = (nome: RegExp) =>
  (screen.getByRole("radio", { name: nome }) as HTMLInputElement).checked;
const escrever = (rotulo: RegExp, valor: string) =>
  fireEvent.change(screen.getByLabelText(rotulo), { target: { value: valor } });
const botao = () => screen.getByRole("button", { name: /^Devolver/ }) as HTMLButtonElement;

describe("Plataforma: devolver mensalidade", () => {
  it("fatura contestada não tem botão, e a que falhou diz o próximo passo", async () => {
    await abrir();
    expect(await screen.findByText(/Contestada no banco/)).toBeTruthy();
    expect(screen.getByText("Falta saldo na conta da plataforma na Stripe.")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /Devolver a mensalidade/ })).toHaveLength(1);
  });

  it("tudo: nenhuma escolha marcada, e 'encerrar' diz quantos horários continuam valendo", async () => {
    await abrirPedido();
    expect([/Encerrar o plano/, /fim do período/, /Manter/].map(marcada)).toEqual([
      false,
      false,
      false,
    ]);
    expect(screen.getByText(/7 horários futuros marcados, e eles continuam valendo/)).toBeTruthy();
    escrever(/Motivo/, "engano");
    escrever(/Para confirmar/, "99,00");
    expect(botao().disabled).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: /Encerrar o plano/ }));
    expect(botao().disabled).toBe(false);
  });

  it("parte: 'manter' já marcada; valor escrito diferente não libera; duplo toque manda um pedido", async () => {
    fns.devolver.mockReturnValue(new Promise(() => {}));
    await abrirPedido();
    fireEvent.click(screen.getByRole("radio", { name: "Uma parte" }));
    expect(marcada(/Manter/)).toBe(true);
    escrever(/Valor da parte/, "30,00");
    escrever(/Motivo/, "engano");
    escrever(/Para confirmar/, "3,00");
    expect(botao().disabled).toBe(true);
    escrever(/Para confirmar/, "30,00");
    const confirmar = botao();
    fireEvent.click(confirmar);
    fireEvent.click(confirmar);
    await waitFor(() => expect(fns.devolver).toHaveBeenCalledTimes(1));
    expect(fns.devolver.mock.calls[0]![0].data).toMatchObject({
      shopId: "loja-1",
      fatura: "in_2",
      valorCentavos: 3000,
      valorDigitado: "30,00",
      escolha: "manter",
    });
  });

  it("queda sem resposta: a nova tentativa leva o mesmo pedido; recusa leva um novo", async () => {
    fns.devolver
      .mockRejectedValueOnce(new Error("Failed to fetch"))
      .mockResolvedValueOnce({ resultado: "recusada", mensagem: "Falta saldo." })
      .mockResolvedValueOnce({ resultado: "devolvida", id: "x" });
    await abrirPedido();
    fireEvent.click(screen.getByRole("radio", { name: /Manter/ }));
    escrever(/Motivo/, "engano");
    escrever(/Para confirmar/, "99,00");
    for (const vez of [1, 2, 3]) {
      await waitFor(() => expect(botao().disabled).toBe(false));
      fireEvent.click(botao());
      await waitFor(() => expect(fns.devolver).toHaveBeenCalledTimes(vez));
    }
    const pedidos = fns.devolver.mock.calls.map((c) => c[0].data.pedido);
    expect(pedidos[1]).toBe(pedidos[0]);
    expect(pedidos[2]).not.toBe(pedidos[1]);
  });

  it("entrada antiga: pede para entrar de novo e volta para a cobrança", async () => {
    fns.devolver.mockResolvedValue({ resultado: "reautenticar" });
    await abrirPedido();
    fireEvent.click(screen.getByRole("radio", { name: /Manter/ }));
    escrever(/Motivo/, "engano");
    escrever(/Para confirmar/, "99,00");
    fireEvent.click(botao());
    fireEvent.click(await screen.findByRole("button", { name: "Entrar de novo" }));
    await waitFor(() =>
      expect(fns.navegar).toHaveBeenCalledWith({
        to: "/login",
        search: { redirect: "/platform/billing" },
      }),
    );
  });

  it("não conseguiu ler: diz isso e deixa tentar de novo", async () => {
    fns.ler.mockRejectedValueOnce(new Error("fora do ar"));
    await abrir();
    expect((await screen.findByRole("alert")).textContent).toContain("Não foi possível ler");
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await screen.findByText("Mensalidades pagas na Stripe");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
