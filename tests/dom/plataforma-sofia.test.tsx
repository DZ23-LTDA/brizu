import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/* R64 V18: a pausa de emergência da Sofia diz com clareza se funcionou; painel que não carregou diz que não carregou. */
const LOJA = "11111111-1111-4111-8111-111111111111";
const mocks = vi.hoisted(() => ({
  telas: [] as Array<() => ReactNode>,
  painel: vi.fn(),
  pausar: vi.fn(),
  seguranca: vi.fn(),
  sucesso: vi.fn(),
  erro: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.telas.push(opcoes.component);
    return opcoes;
  },
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("sonner", () => ({ toast: { success: mocks.sucesso, error: mocks.erro } }));
vi.mock("@/lib/plataforma/platform-ops.functions", () => ({
  platformSofiaOverview: () => mocks.painel(),
  platformSofiaSetPause: (a: unknown) => mocks.pausar(a),
  platformSofiaUpdatePrompt: vi.fn(),
  platformSecurityOverview: () => mocks.seguranca(),
}));

await import("@/routes/_authenticated/platform.sofia");
await import("@/routes/_authenticated/platform.security");
const [Sofia, Seguranca] = mocks.telas;

function montar(Tela: () => ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Tela />
    </QueryClientProvider>,
  );
  return client;
}
const painel = () => ({
  shops: [{ id: LOJA, name: "Loja Prova", ai_paused_until: null }],
  threads: [],
  actions: [],
  stats: { threads: 0, actions: 0, failed: 0 },
});

beforeEach(() => {
  for (const f of [mocks.painel, mocks.pausar, mocks.seguranca, mocks.sucesso, mocks.erro]) {
    f.mockReset();
  }
  mocks.painel.mockResolvedValue(painel());
});

async function abrirLoja() {
  montar(Sofia);
  await screen.findByRole("option", { name: "Loja Prova" });
  fireEvent.change(screen.getByLabelText("Estabelecimento"), { target: { value: LOJA } });
  await screen.findByText("Sem pausa agora");
}

describe("operação da Sofia", () => {
  it("pausou: mostra até quando, com o horário confirmado pelo servidor", async () => {
    const until = "2030-01-02T15:00:00.000Z";
    mocks.pausar.mockResolvedValue({ ok: true, registrado: true, until });
    await abrirLoja();
    fireEvent.click(screen.getByRole("button", { name: "Pausar 1h" }));
    await waitFor(() =>
      expect(mocks.sucesso).toHaveBeenCalledWith(
        `Sofia pausada até ${new Date(until).toLocaleString("pt-BR")}`,
      ),
    );
  });

  it("não pausou: o erro fica na tela e nada diz que deu certo", async () => {
    mocks.pausar.mockRejectedValue(
      new Error("A Sofia NÃO foi pausada: considere que ela continua respondendo."),
    );
    await abrirLoja();
    fireEvent.click(screen.getByRole("button", { name: "Pausar 24h" }));
    await waitFor(() =>
      expect(mocks.erro).toHaveBeenCalledWith(expect.stringContaining("NÃO foi pausada"), {
        duration: Infinity,
      }),
    );
    expect(mocks.sucesso).not.toHaveBeenCalled();
  });

  it("painel que não carregou avisa e repete; não diz 'Sem ações'", async () => {
    mocks.painel.mockRejectedValueOnce(new Error("Não foi possível ler as ações da Sofia."));
    montar(Sofia);
    expect((await screen.findByRole("alert")).textContent).toContain("Não foi possível ler");
    expect(screen.queryByText("Sem ações.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Sem ações.")).toBeTruthy();
  });
});

describe("segurança da plataforma", () => {
  it("erro não fica em 'Carregando' para sempre, e a ação aparece em português", async () => {
    mocks.seguranca.mockRejectedValueOnce(new Error("Não foi possível ler a auditoria."));
    const client = montar(Seguranca);
    expect((await screen.findByRole("alert")).textContent).toContain("Não foi possível ler");
    mocks.seguranca.mockResolvedValue({
      sensitive: [{ id: "e1", action: "user.banned", created_at: "2026-01-01T00:00:00Z" }],
      suspicious_ips: [],
      banned_users: [],
      totals: { events: 1, banned: 0, sensitive: 1 },
    });
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Conta bloqueada")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();

    // já com dados: a atualização que falha avisa, sem esconder o que estava na tela
    mocks.seguranca.mockRejectedValue(new Error("Não foi possível ler a auditoria."));
    await act(() => client.refetchQueries());
    expect((await screen.findByRole("alert")).textContent).toContain("Não foi possível ler");
    expect(screen.getByText("Conta bloqueada")).toBeTruthy();
  });
});
