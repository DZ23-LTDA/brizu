import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/* O caminho da dona até assinar, na plataforma (20261124003775). */
const ler = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/plataforma/caminho-ate-assinar.functions", () => ({
  lerCaminhoAteAssinar: ler,
  PERIODOS: [30, 90, 365],
}));

const { CaminhoAteAssinar } = await import("@/components/platform/caminho-ate-assinar");

const VAZIO = {
  site: {},
  empresas: { criadas: 0, com_servico: 0, com_agendamento: 0, assinaram: 0 },
};
const CHEIO = {
  site: {
    negocios: { total: 1200, origens: {} },
    planos: { total: 40, origens: { instagram: 10, google: 20 } },
  },
  empresas: { criadas: 8, com_servico: 6, com_agendamento: 4, assinaram: 1 },
};

function montar() {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={cliente}>
      <CaminhoAteAssinar />
    </QueryClientProvider>,
  );
}
const quadro = (nome: string) => screen.findByRole("region", { name: nome });
const linhas = (regiao: HTMLElement) =>
  within(regiao)
    .getAllByRole("listitem")
    .map((l) => l.textContent);

beforeEach(() => {
  ler.mockReset();
  vi.stubEnv("VITE_MEDICAO_DO_SITE", "true");
});
afterEach(() => vi.unstubAllEnvs());

describe("caminho até assinar", () => {
  it("separa passagens de empresas e só calcula porcentagem entre empresas", async () => {
    ler.mockResolvedValue(CHEIO);
    montar();
    const site = await quadro("No site: passagens");
    expect(linhas(site)).toEqual([
      "Viram a parte de negócios na página inicial1.200",
      "Abriram a página de planos40No mês passado: Google 20, Instagram 10",
      "Começaram o cadastro0",
    ]);
    expect(site.textContent).not.toContain("%");
    const empresas = await quadro("No Brizu: empresas");
    expect(linhas(empresas)).toEqual([
      "Criaram a empresa8",
      "Cadastraram o primeiro serviço6 (75,0%)",
      "Marcaram o primeiro agendamento4 (50,0%)",
      "Assinaram um plano1 (12,5%)",
    ]);
    expect(empresas.textContent).toContain("os dois quadros não se comparam");
    expect(empresas.textContent).toContain("só para testar também conta");
    expect(empresas.textContent).toContain("sem nunca ter sido paga também conta como assinada");
  });

  it("vazio é dito, sem zero por cento inventado", async () => {
    ler.mockResolvedValue(VAZIO);
    montar();
    expect((await quadro("No site: passagens")).textContent).toContain("Ainda sem visitas.");
    const empresas = await quadro("No Brizu: empresas");
    expect(empresas.textContent).toContain("Nenhuma empresa criada neste período.");
    expect(empresas.textContent).not.toMatch(/NaN|%/);
  });

  it("com a contagem desligada, diz isso em vez de parecer falta de visita", async () => {
    vi.stubEnv("VITE_MEDICAO_DO_SITE", "false");
    ler.mockResolvedValue(VAZIO);
    montar();
    const site = await quadro("No site: passagens");
    expect(site.textContent).toContain("A contagem no site está desligada.");
    expect(site.textContent).not.toContain("Ainda sem visitas");
  });

  it("trocar o período não mostra os números do anterior", async () => {
    ler.mockResolvedValueOnce(CHEIO);
    let responder = (_: unknown) => {};
    ler.mockReturnValueOnce(new Promise((r) => (responder = r)));
    montar();
    await quadro("No Brizu: empresas");
    fireEvent.click(screen.getByRole("button", { name: "12 meses" }));
    expect((await screen.findByRole("status")).textContent).toContain("Carregando");
    expect(screen.queryByRole("region")).toBeNull();
    expect(ler).toHaveBeenLastCalledWith({ data: { dias: 365 } });
    responder(VAZIO);
    await quadro("No Brizu: empresas");
    expect(screen.getByRole("button", { name: "12 meses" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("falha tem aviso e nova tentativa", async () => {
    ler.mockRejectedValueOnce(new Error("fora"));
    ler.mockResolvedValue(CHEIO);
    montar();
    expect(await screen.findByText(/Não foi possível ler/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /tentar/i }));
    await quadro("No Brizu: empresas");
  });
});
