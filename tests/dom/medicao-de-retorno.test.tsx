import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Bloco "Retorno" do Início: só totais, com carregando, vazio e erro. */
const rpc = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (...a: unknown[]) => rpc(...a) },
}));

const { MedicaoDeRetorno } = await import("@/components/admin/medicao-de-retorno");
const { gerenciaALoja } = await import("@/lib/loja/gerencia-da-loja");

const tela = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MedicaoDeRetorno shopId="loja-1" dias={30} />
    </QueryClientProvider>,
  );
const resposta = (data: unknown) => rpc.mockResolvedValue({ data, error: null });
const linha = (rotulo: string) => screen.getByText(rotulo).closest("li")!.textContent;

describe("Retorno", () => {
  beforeEach(() => rpc.mockReset());
  afterEach(cleanup);

  it("pede a loja e o período ao banco e mostra a volta e os passos", async () => {
    resposta({
      clientes: 40,
      voltaram: 10,
      passos: { booking_started: 50, service_selected: 25, booking_completed: 30 },
    });
    tela();
    expect(await screen.findByText("25%")).toBeTruthy();
    expect(screen.getByText("10 de 40 clientes voltaram.")).toBeTruthy();
    expect(screen.queryByText(/Poucos clientes/)).toBeNull();
    expect(rpc).toHaveBeenCalledWith("brizu_medicao_de_retorno", { _shop_id: "loja-1", _dias: 30 });
    expect(linha("Abriu o agendamento")).toBe("Abriu o agendamento50");
    expect(linha("Escolheu o serviço")).toBe("Escolheu o serviço25 (50% do anterior)");
    // passo sem contagem aparece com zero; depois de zero não há porcentagem
    expect(linha("Escolheu o profissional")).toBe("Escolheu o profissional0 (0% do anterior)");
    expect(linha("Escolheu a data")).toBe("Escolheu a data0");
    expect(linha("Concluiu")).toBe("Concluiu30");
  });

  it("poucos clientes: avisa que a porcentagem balança; nunca passa de 100%", async () => {
    resposta({
      clientes: 1,
      voltaram: 1,
      passos: { booking_started: 1, service_selected: 3 },
    });
    tela();
    expect(await screen.findByText("1 de 1 cliente voltou.")).toBeTruthy();
    expect(screen.getByText(/Poucos clientes/)).toBeTruthy();
    expect(linha("Escolheu o serviço")).toContain("(100% do anterior)");
  });

  it("loja nova: diz o que falta, sem 0% inventado", async () => {
    resposta({ clientes: 0, voltaram: 0, passos: { booking_completed: 4 } });
    tela();
    expect(await screen.findByText(/há mais de 60 dias/)).toBeTruthy();
    expect(screen.getByText("Ainda sem passos contados neste período.")).toBeTruthy();
    expect(screen.queryByText(/%/)).toBeNull();
  });

  it("carregando e erro, com tentar de novo", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: "57014" } });
    tela();
    expect(screen.getByRole("status")).toBeTruthy();
    expect(await screen.findByRole("alert")).toBeTruthy();
    resposta({ clientes: 0, voltaram: 0, passos: {} });
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Volta em 60 dias")).toBeTruthy();
  });
});

describe("quem vê a medição", () => {
  const contexto = (role: string, shopId = "loja-1", kind = "admin") => [{ kind, shopId, role }];
  it.each(["owner", "admin", "manager"])("%s da loja vê", (role) => {
    expect(gerenciaALoja(contexto(role), "loja-1")).toBe(true);
  });
  it.each([
    ["recepção", contexto("reception")],
    ["profissional", contexto("professional")],
    ["gerente de outra loja", contexto("manager", "loja-2")],
    ["cliente", contexto("owner", "loja-1", "client")],
  ])("%s não vê", (_quem, contextos) => {
    expect(gerenciaALoja(contextos, "loja-1")).toBe(false);
  });
});
