import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";

import { RamosDaTelaProvider } from "@/hooks/use-texto-do-ramo";

vi.mock("@tanstack/react-start", async (original) => ({
  ...(await original<typeof import("@tanstack/react-start")>()),
  useServerFn: (fn: unknown) => fn,
}));
vi.mock("@/lib/ausencia.functions", () => ({
  listarHorariosDaAusencia: async () => [
    {
      id: "h1",
      cliente: null,
      servico: "Consulta",
      inicio: "2027-01-10T12:00:00Z",
      sinal: null,
      para: [],
    },
  ],
  resolverHorario: vi.fn(),
}));

const { HorariosParaResolver } = await import("@/components/agenda/horarios-para-resolver");

const PESSOAS = [
  ["barbearia", "cliente"],
  ["clinica", "paciente"],
  ["academia", "aluno"],
] as const;

afterEach(cleanup);

it.each(PESSOAS)(
  "o horário sem nome e a conferência usam a palavra do ramo (%s)",
  async (ramo, pessoa) => {
    const Pessoa = pessoa[0]!.toUpperCase() + pessoa.slice(1);
    render(
      <RamosDaTelaProvider value={[ramo]}>
        <QueryClientProvider client={new QueryClient()}>
          <HorariosParaResolver
            ausenciaId="a1"
            profissionalId="p1"
            nome="Bia"
            fuso="America/Sao_Paulo"
            aoFechar={vi.fn()}
          />
        </QueryClientProvider>
      </RamosDaTelaProvider>,
    );
    expect(await screen.findByText(`${Pessoa}, Consulta`)).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "oferecer" } });
    fireEvent.click(screen.getByRole("button", { name: "Conferir" }));
    expect(screen.getByText(new RegExp(`O ${pessoa} recebe um aviso só`))).toBeTruthy();
  },
);
