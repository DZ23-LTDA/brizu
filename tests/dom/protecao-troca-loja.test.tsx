import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

type Chamada = { fn: string; data: Record<string, unknown> };

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  shop: { id: "shop-a", timezone: "America/Sao_Paulo" } as { id: string; timezone?: string } | null,
  espera: [] as unknown[],
  faltas: [] as unknown[],
  erroDasFaltas: null as Error | null,
  chamadas: [] as Chamada[],
  // políticas que cada loja devolve; a da B fica pendente até o teste soltar
  pendentes: [] as Array<() => void>,
  segurarB: false,
  // loja em modo de leitura, sem política salva
  soLeitura: false,
}));

const politica = (loja: string) =>
  mocks.soLeitura
    ? {
        politica: {
          shop_id: loja,
          enabled: false,
          free_window_hours: 24,
          partial_window_hours: 2,
          partial_percent: 50,
          no_show_percent: 100,
        },
        salva: false,
        podeAlterar: false,
        semAlterar: "modo_leitura",
      }
    : {
        politica: {
          shop_id: loja,
          enabled: true,
          free_window_hours: loja === "shop-a" ? 11 : 22,
          partial_window_hours: 2,
          partial_percent: 50,
          no_show_percent: 100,
        },
        salva: true,
        podeAlterar: true,
        semAlterar: null,
      };

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return opcoes;
  },
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: mocks.shop, loading: false }),
}));
vi.mock("@/components/admin/regra-de-faltas", () => ({ RegraDeFaltasCard: () => null }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: (a: { data: Record<string, unknown> }) => unknown) => fn,
}));
const registrar =
  (fn: string, resposta: (data: Record<string, unknown>) => unknown) =>
  ({ data }: { data: Record<string, unknown> }) => {
    mocks.chamadas.push({ fn, data });
    const valor = resposta(data);
    if (mocks.segurarB && data.shopId === "shop-b") {
      return new Promise((ok) => mocks.pendentes.push(() => ok(valor)));
    }
    return Promise.resolve(valor);
  };
vi.mock("@/lib/financeiro/revenue-protection.functions", () => ({
  getCancellationPolicy: registrar("policy", (d) => politica(d.shopId as string)),
  updateCancellationPolicy: registrar("save", () => ({ ok: true })),
  listWaitingList: registrar("waiting", (d) => {
    if (d.shopId === "shop-erro")
      return Promise.reject(
        Object.assign(
          new Error(
            'new row violates row-level security policy "dz23_write_gate" for table "barber_waiting_list"',
          ),
          { code: "42501" },
        ),
      );
    return mocks.espera;
  }),
  revenueProtectionMetrics: registrar("metrics", () => ({
    showRate: 90,
    noShowRate: 10,
    protectedRevenue: 0,
    recoveredRevenue: 0,
  })),
}));
vi.mock("@/lib/financeiro/revenue-charges.functions", () => ({
  listNoShowEvents: () =>
    mocks.erroDasFaltas ? Promise.reject(mocks.erroDasFaltas) : Promise.resolve(mocks.faltas),
  conferirFaltaNaStripe: () => Promise.resolve({ ok: true, mensagem: "" }),
}));

await import("@/routes/_authenticated/admin/protecao");

function renderizar() {
  const Tela = mocks.componente!;
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const arvore = () => (
    <QueryClientProvider client={cliente}>
      <Tela />
    </QueryClientProvider>
  );
  const r = render(arvore());
  return { rerender: () => r.rerender(arvore()) };
}

afterEach(() => {
  cleanup();
  mocks.soLeitura = false;
  mocks.erroDasFaltas = null;
  toast.error.mockClear();
});

describe("Proteção de receita na troca de loja", () => {
  it("a política da A some na troca e nunca é salva na B", async () => {
    mocks.shop = { id: "shop-a" };
    mocks.chamadas = [];
    mocks.pendentes = [];
    mocks.segurarB = true;
    const { rerender } = renderizar();
    // política da A na tela
    expect(await screen.findByDisplayValue("11")).toBeTruthy();

    mocks.shop = { id: "shop-b" };
    rerender();
    // B ainda não respondeu: nada da A na tela, nem botão de salvar
    expect(screen.queryByDisplayValue("11")).toBeNull();
    expect(screen.queryByRole("button", { name: /salvar política/i })).toBeNull();

    // B responde: aparece a política da B, e salvar vai para a B com os valores da B
    await act(async () => {
      for (const solta of mocks.pendentes.splice(0)) solta();
    });
    expect(await screen.findByDisplayValue("22")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /salvar política/i }));
    await act(async () => {});
    const salvos = mocks.chamadas.filter((c) => c.fn === "save");
    expect(salvos).toHaveLength(1);
    expect(salvos[0].data).toMatchObject({ shopId: "shop-b", freeWindowHours: 22 });
  });

  it("loja em modo de leitura sem política abre a tela, mostra os valores e não deixa salvar", async () => {
    mocks.shop = { id: "shop-a" };
    mocks.chamadas = [];
    mocks.pendentes = [];
    mocks.segurarB = false;
    mocks.soLeitura = true;
    renderizar();

    expect(await screen.findByLabelText("Janela grátis (h)")).toHaveProperty("value", "24");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
    expect(screen.getByTestId("politica-nao-salva").textContent).toMatch(
      /Nenhuma taxa é cobrada enquanto a política não for salva/,
    );
    const salvar = screen.getByRole("button", { name: /salvar política/i });
    expect(salvar).toHaveProperty("disabled", true);
    expect(salvar.getAttribute("aria-describedby")).toBe("motivo-sem-salvar");
    expect(document.getElementById("motivo-sem-salvar")?.textContent).toBe(
      "O plano precisa ser regularizado pela dona. Até lá, só dá para encerrar o que já existe.",
    );
    expect(screen.getByLabelText("Janela grátis (h)")).toHaveProperty("disabled", true);
    expect(
      screen
        .getByRole("switch", { name: /política de cancelamento ligada/i })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(screen.getByRole("switch", { name: /política de cancelamento ligada/i })).toHaveProperty(
      "disabled",
      true,
    );

    fireEvent.click(salvar);
    await act(async () => {});
    expect(mocks.chamadas.filter((c) => c.fn === "save")).toHaveLength(0);
  });

  it("erro do banco na carga vira texto em português, nunca o inglês cru", async () => {
    mocks.shop = { id: "shop-erro" };
    mocks.chamadas = [];
    mocks.segurarB = false;
    renderizar();
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(toast.error).toHaveBeenCalledWith(
      "O plano precisa ser regularizado pela dona. Até lá, só dá para encerrar o que já existe.",
    );
  });

  it("loja de Manaus: a janela da espera, a falta e a cobrança estão na hora de lá", async () => {
    mocks.segurarB = false;
    mocks.shop = { id: "shop-m", timezone: "America/Manaus" };
    mocks.espera = [
      {
        id: "e1",
        status: "waiting",
        window_start: "2026-12-25T03:30:00Z",
        window_end: "2026-12-25T15:00:00Z",
        client: { name: "Ana" },
        service: null,
      },
    ];
    mocks.faltas = [
      {
        id: "f1",
        scheduled_at: "2026-12-25T02:00:00Z",
        charged_at: "2026-12-25T03:45:00Z",
        charge_status: "paid",
        charge_amount: 50,
        client: { name: "Caio" },
        stripe_error: null,
      },
    ];
    try {
      renderizar();
      expect(
        await screen.findByText("Janela: 24/12/2026, 23:30 até 25/12/2026, 11:00"),
      ).toBeTruthy();
      expect(await screen.findByText("Caio, 24/12/2026, 22:00")).toBeTruthy();
      expect(screen.getByText(/cobrado em 24\/12\/2026, 23:45/)).toBeTruthy();
    } finally {
      mocks.espera = [];
      mocks.faltas = [];
    }
  });

  it("faltas que não carregam viram aviso com nova tentativa, nunca lista vazia", async () => {
    mocks.segurarB = false;
    mocks.shop = { id: "shop-a", timezone: "America/Sao_Paulo" };
    mocks.erroDasFaltas = new Error("forbidden: only the shop owner");
    renderizar();
    const aviso = await screen.findByRole("alert");
    expect(aviso.textContent).not.toMatch(/forbidden/);
    expect(screen.queryByText("Nenhum evento registrado.")).toBeNull();

    mocks.erroDasFaltas = null;
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Nenhum evento registrado.")).toBeTruthy();
  });

  it("a cobrança que falhou mostra a frase nossa, nunca o texto gravado", async () => {
    mocks.shop = { id: "shop-a", timezone: "America/Sao_Paulo" };
    mocks.faltas = [
      {
        id: "f2",
        scheduled_at: "2026-12-25T02:00:00Z",
        charged_at: null,
        charge_status: "failed",
        charge_amount: 50,
        client: { name: "Caio" },
        stripe_error: "No such customer: 'cus_123'",
      },
    ];
    try {
      renderizar();
      expect(
        await screen.findByText(
          "Não foi possível concluir esta cobrança. Confira na Stripe antes de tentar de novo. Se continuar, avise o suporte.",
        ),
      ).toBeTruthy();
      expect(screen.queryByText(/cus_123/)).toBeNull();
    } finally {
      mocks.faltas = [];
    }
  });
});
