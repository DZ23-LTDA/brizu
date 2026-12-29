import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { RamosDaTelaProvider } from "@/hooks/use-texto-do-ramo";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** 3533: quem vê que a venda online parou, o que cada pessoa lê, e a lista da plataforma. */
const m = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: m.rpc } }));

import { AvisoDoPrazoDosTermos } from "@/components/pagamentos/aviso-do-prazo-dos-termos";
import { QuemFaltaAceitar } from "@/components/plataforma/termos/quem-falta-aceitar";

const responde = (data: unknown) => m.rpc.mockResolvedValue({ data, error: null });
const VENCIDO = "2026-01-10T12:00:00Z";
const FUTURO = "2099-01-10T12:00:00Z";

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("em Recebimentos", () => {
  const abrir = () =>
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <AvisoDoPrazoDosTermos shopId="l1" />
      </QueryClientProvider>,
    );
  const prazo = (extra: object) => ({
    prazo: VENCIDO,
    parada: true,
    fuso: "America/Sao_Paulo",
    sou_a_dona: false,
    ...extra,
  });

  it("a dona lê onde aceitar; a gerência lê que só a dona resolve", async () => {
    responde(prazo({ sou_a_dona: true }));
    abrir();
    expect(
      await screen.findByRole("heading", { name: "A venda online parou em 10/01/2026" }),
    ).toBeTruthy();
    expect(screen.getByText(/Falta o seu aceite.*volta na hora do aceite/)).toBeTruthy();
    expect(screen.getByText(/pagam no local\. Devoluções e contestações/)).toBeTruthy();
    cleanup();
    responde(prazo({}));
    abrir();
    expect(await screen.findByText(/Só ela pode aceitar/)).toBeTruthy();
  });

  it("antes do prazo, diz quando para; sem prazo, sem acesso ou sem leitura, não mostra nada", async () => {
    responde(prazo({ prazo: FUTURO, parada: false }));
    abrir();
    expect(
      await screen.findByRole("heading", { name: "A venda online para em 10/01/2099" }),
    ).toBeTruthy();
    expect(screen.queryByText(/volta na hora/)).toBeNull();
    for (const resposta of [
      { data: prazo({ prazo: null, parada: false }), error: null },
      { data: null, error: null },
      { data: null, error: { message: "fora do ar" } },
    ]) {
      cleanup();
      m.rpc.mockClear();
      m.rpc.mockResolvedValue(resposta);
      const { container } = abrir();
      await waitFor(() => expect(m.rpc).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(container.textContent).toBe(""));
    }
  });
});

describe("na plataforma", () => {
  const loja = (id: string, extra: object = {}) => ({
    id,
    nome: `Salão ${id}`,
    fuso: "America/Sao_Paulo",
    ultima_aceita: 1,
    prazo: VENCIDO,
    vende_online: true,
    ...extra,
  });
  const pagina = (estabelecimentos: object[], faltam: number, paradas = 0) => ({
    exigida: 2,
    faltam,
    paradas,
    estabelecimentos,
  });

  it("mostra quem falta, até quando, e busca o resto sem repetir ninguém", async () => {
    responde(
      pagina(
        [
          loja("a"),
          loja("b", { prazo: FUTURO, ultima_aceita: null }),
          loja("c", { vende_online: false }),
          loja("d", { prazo: null }),
        ],
        5,
        1,
      ),
    );
    render(<QuemFaltaAceitar />);
    expect(await screen.findByText("A venda online parou em 10/01/2026.")).toBeTruthy();
    expect(screen.getByText("A venda online para em 10/01/2099.")).toBeTruthy();
    expect(screen.getByText("Não vende online. O prazo é 10/01/2026.")).toBeTruthy();
    expect(screen.getByText(/^Sem prazo/)).toBeTruthy();
    expect(screen.getByText("Nunca aceitou")).toBeTruthy();
    expect(screen.getByText(/5 estabelecimentos ainda não aceitaram a versão 2/)).toBeTruthy();
    responde(pagina([loja("d", { prazo: null }), loja("e")], 5, 1));
    fireEvent.click(screen.getByRole("button", { name: "Ver mais" }));
    expect(await screen.findByText("Salão e")).toBeTruthy();
    expect(screen.getAllByText("Salão d")).toHaveLength(1);
    expect(m.rpc).toHaveBeenLastCalledWith("brizu_termos_situacao", { _pagina: 1 });
    expect(screen.queryByRole("button", { name: "Ver mais" })).toBeNull();
  });

  it("todas aceitaram; e a falha tem como tentar de novo", async () => {
    m.rpc.mockResolvedValueOnce({ data: null, error: { message: "x" } });
    render(<QuemFaltaAceitar />);
    const tentar = await screen.findByRole("button", { name: /Tentar/ });
    responde(pagina([], 0));
    fireEvent.click(tentar);
    expect(await screen.findByText("Todas as donas já aceitaram a versão 2.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

const PESSOAS = [
  ["barbearia", "cliente"],
  ["clinica", "paciente"],
  ["academia", "aluno"],
] as const;
it.each(PESSOAS)("o aviso do prazo usa a palavra do ramo (%s)", async (ramo, pessoa) => {
  for (const [parada, comeco] of [
    [true, "Enquanto isso, seus"],
    [false, "Se parar, seus"],
  ] as const) {
    responde({
      prazo: parada ? VENCIDO : FUTURO,
      parada,
      fuso: "America/Sao_Paulo",
      sou_a_dona: false,
    });
    render(
      <RamosDaTelaProvider value={[ramo]}>
        <QueryClientProvider client={new QueryClient()}>
          <AvisoDoPrazoDosTermos shopId="l1" />
        </QueryClientProvider>
      </RamosDaTelaProvider>,
    );
    expect(await screen.findByText(new RegExp(`${comeco} ${pessoa}s continuam`))).toBeTruthy();
    cleanup();
  }
});
