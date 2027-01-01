import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CustoDoEstabelecimento, CustosDeIa } from "@/lib/plataforma/custos-de-ia.server";

const estado = vi.hoisted(() => ({ ler: vi.fn(), definir: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => ({ options: opcoes }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: <T,>(fn: T) => fn }));
vi.mock("@/lib/plataforma/platform-centers.functions", () => ({
  platformCustosDeIa: estado.ler,
  platformDefinirTarifaDoWhatsapp: estado.definir,
}));

const m = (await import("@/routes/_authenticated/platform.custos")) as unknown as {
  Route: { options: { component: () => ReactNode } };
};
const Tela = m.Route.options.component;

const gasto = (mudanca = {}) => ({
  centavos: 0,
  parcial: false,
  semPreco: [],
  semMedida: 0,
  perdidos: 0,
  proprias: 0,
  chamadas: 0,
  ...mudanca,
});
const item = (nome: string, mudanca: Partial<CustoDoEstabelecimento>): CustoDoEstabelecimento => ({
  id: nome,
  nome,
  plano: "pro",
  situacao: "active",
  pagaCentavos: 10990,
  gasto: gasto({ centavos: 1000, chamadas: 5 }),
  whatsapp: { mensagens: 0, centavos: null },
  margemCentavos: 9990,
  nivel: "normal",
  teto: { resposta: 10, audio: 0 },
  ...mudanca,
});
const resposta = (mudanca: Partial<CustosDeIa> = {}): CustosDeIa => ({
  mes: "2026-12",
  mesAtual: "2026-12",
  semAudioEVoz: false,
  tarifaDoWhatsapp: null,
  itens: [],
  daPlataforma: gasto(),
  ...mudanca,
});
const abrir = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Tela />
    </QueryClientProvider>,
  );
const cartao = async (nome: string) =>
  within((await screen.findByRole("heading", { name: nome })).closest("li")!);

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-27T12:00:00Z"), toFake: ["Date"] });
  estado.ler.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("mostra gasto, quanto paga, sobra, a regra e quem está perto do limite", async () => {
  estado.ler.mockResolvedValue(
    resposta({
      itens: [
        item("Prejuízo", {
          nivel: "prejuizo",
          gasto: gasto({ centavos: 12000, chamadas: 9 }),
          margemCentavos: -1010,
          teto: { resposta: 4800, audio: 2399 },
        }),
        item("Sem uso", { gasto: gasto() }),
      ],
    }),
  );
  abrir();
  const c = await cartao("Prejuízo");
  expect(c.getByText("Gasta tudo o que paga, ou mais")).toBeTruthy();
  expect(c.getByText(/^R\$\s120,00$/)).toBeTruthy();
  expect(c.getByText(/^R\$\s109,90$/)).toBeTruthy();
  expect(c.getByText(/^-\s?R\$\s?10,10$/)).toBeTruthy();
  expect(c.getByText("Perto do limite do mês: 4.800 de 6.000 respostas.")).toBeTruthy();
  expect(c.queryByText(/áudios/)).toBeNull();
  expect(screen.getByText(/chega a 30%.*chega a 100%.*R\$\s23,97/)).toBeTruthy();
  expect(screen.getByText("1 estabelecimento sem uso neste mês.")).toBeTruthy();
  expect(screen.queryByText(/não inclui áudio e voz/)).toBeNull();
});

it("o que falta aparece por extenso, e o valor vira 'pelo menos'", async () => {
  estado.ler.mockResolvedValue(
    resposta({
      semAudioEVoz: true,
      itens: [
        item("Incompleto", {
          gasto: gasto({
            centavos: 500,
            parcial: true,
            chamadas: 9,
            semPreco: ["modelo-novo"],
            semMedida: 2,
            perdidos: 1,
            proprias: 1,
          }),
        }),
      ],
    }),
  );
  abrir();
  const c = await cartao("Incompleto");
  expect(c.getByText(/^pelo menos R\$\s5,00$/)).toBeTruthy();
  expect(c.getByText(/^no máximo R\$\s99,90$/)).toBeTruthy();
  expect(c.getByText(/^Medida incompleta neste mês/)).toBeTruthy();
  expect(c.getByText(/^2 chamadas sem medida/)).toBeTruthy();
  expect(c.getByText("Sem preço na tabela: modelo-novo.")).toBeTruthy();
  expect(c.getByText(/^1 chamada no servidor próprio/)).toBeTruthy();
  expect(screen.getByText("Neste mês a conta não inclui áudio e voz.")).toBeTruthy();
});

it("troca de mês e não passa do corrente", async () => {
  estado.ler.mockResolvedValue(resposta());
  abrir();
  await screen.findByText("Nenhum estabelecimento usou a Sofia nem enviou mensagem neste mês.");
  expect(screen.getByRole("button", { name: "Mês seguinte" })).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: "Mês anterior" }));
  await vi.waitFor(() =>
    expect(estado.ler.mock.calls.map((c) => c[0].data.mes)).toEqual(["2026-12", "2026-11"]),
  );
  expect(screen.getByRole("button", { name: "Mês seguinte" })).toHaveProperty("disabled", false);
});

it("não volta além do que a limpeza diária guarda inteiro", async () => {
  estado.ler.mockResolvedValue(resposta());
  abrir();
  const anterior = () => screen.getByRole("button", { name: "Mês anterior" });
  for (let i = 0; i < 12; i++) fireEvent.click(anterior());
  await vi.waitFor(() => expect(estado.ler.mock.calls.at(-1)![0].data.mes).toBe("2025-12"));
  expect(anterior()).toHaveProperty("disabled", true);
});

it("leitura que falha diz que falhou e deixa tentar de novo, sem mostrar zero", async () => {
  estado.ler.mockRejectedValueOnce(new Error("caiu")).mockResolvedValue(resposta());
  abrir();
  await screen.findByRole("alert");
  expect(screen.queryByText(/R\$/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
  expect(
    await screen.findByText("Nenhum estabelecimento usou a Sofia nem enviou mensagem neste mês."),
  ).toBeTruthy();
});

it("sem tarifa cadastrada diz não configurado; cadastrar salva em centavos", async () => {
  estado.definir.mockResolvedValue({ ok: true });
  estado.ler.mockResolvedValue(
    resposta({ itens: [item("Salão", { whatsapp: { mensagens: 3, centavos: null } })] }),
  );
  abrir();
  expect(await screen.findByText("não configurado")).toBeTruthy();
  expect(screen.getByText("Não configurada: o WhatsApp fica fora da conta.")).toBeTruthy();
  const salvar = screen.getByRole("button", { name: "Salvar tarifa" }) as HTMLButtonElement;
  expect(salvar.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Valor por mensagem enviada, em reais"), {
    target: { value: "0,0425" },
  });
  fireEvent.click(salvar);
  await vi.waitFor(() => expect(estado.definir).toHaveBeenCalledWith({ data: { centavos: 4.25 } }));
});
