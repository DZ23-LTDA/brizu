import { RamosDaTelaProvider } from "@/hooks/use-texto-do-ramo";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/* 1.260: a gestão descobre que alguém pediu para excluir a conta, e quais horários precisa remanejar. */
const m = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: m.rpc } }));

const { SaidasPedidas } = await import("@/components/admin/saidas-pedidas");

const DIA = 24 * 60 * 60 * 1000;
const daqui = (dias: number) => new Date(Date.now() + dias * DIA + 60_000).toISOString();
const saida = (dias: number, horarios: string[]) => ({
  profissional_id: "p1",
  nome: "Ana",
  prazo: daqui(dias),
  horarios: horarios.map((inicio, i) => ({ id: `h${i}`, inicio })),
});
const mostrar = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <SaidasPedidas shopId="loja-1" fuso="America/Sao_Paulo" />
    </QueryClientProvider>,
  );

beforeEach(() => m.rpc.mockReset());

describe("quem pediu para excluir a conta", () => {
  it("ninguém pediu: nada aparece", async () => {
    m.rpc.mockResolvedValue({ data: [], error: null });
    const { container } = mostrar();
    await waitFor(() =>
      expect(m.rpc).toHaveBeenCalledWith("brizu_saidas_da_equipe", { _shop_id: "loja-1" }),
    );
    expect(container.textContent).toBe("");
  });

  it("diz quem, até quando, e o dia e a hora de cada horário no fuso do estabelecimento", async () => {
    m.rpc.mockResolvedValue({
      data: [saida(10, ["2027-01-05T12:00:00Z", "2027-01-06T17:30:00Z"])],
      error: null,
    });
    const { container } = mostrar();
    expect(await screen.findByText("Ana pediu para excluir a conta")).toBeTruthy();
    expect(container.textContent).toContain("05/01/2027 às 09:00");
    expect(container.textContent).toContain("06/01/2027 às 14:30");
    expect(container.textContent).toContain("com aviso ao cliente");
    expect(screen.queryByText(/^Falta/)).toBeNull();
  });

  it("perto do fim, destaca quantos dias faltam; vencido, diz que venceu", async () => {
    m.rpc.mockResolvedValue({
      data: [
        saida(2, ["2027-01-05T12:00:00Z"]),
        { ...saida(-1, ["2027-01-05T12:00:00Z"]), profissional_id: "p2", nome: "Bia" },
      ],
      error: null,
    });
    mostrar();
    expect(await screen.findByText("Faltam 3 dias")).toBeTruthy();
    expect(screen.getByText("Prazo vencido")).toBeTruthy();
  });

  it("sem horário futuro, diz que não há nada a fazer", async () => {
    m.rpc.mockResolvedValue({ data: [saida(10, [])], error: null });
    mostrar();
    expect(await screen.findByText(/Nenhum horário futuro/)).toBeTruthy();
  });

  it("ATAQUE: leitura que falha não parece que ninguém pediu", async () => {
    m.rpc.mockResolvedValue({ data: null, error: { message: "caiu" } });
    mostrar();
    expect(await screen.findByText(/Não foi possível conferir/)).toBeTruthy();
  });
});

const PESSOAS = [
  ["barbearia", "cliente"],
  ["clinica", "paciente"],
  ["academia", "aluno"],
] as const;

it.each(PESSOAS)("o aviso usa a palavra do ramo (%s)", async (ramo, pessoa) => {
  m.rpc.mockReset().mockResolvedValue({ data: [saida(10, ["2027-01-05T12:00:00Z"])], error: null });
  const { container } = render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RamosDaTelaProvider value={[ramo]}>
        <SaidasPedidas shopId="loja-1" fuso="America/Sao_Paulo" />
      </RamosDaTelaProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(container.textContent).toContain(`com aviso ao ${pessoa}`));
  cleanup();
});
