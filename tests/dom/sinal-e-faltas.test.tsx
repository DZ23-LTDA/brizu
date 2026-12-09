import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Card "Sinal recebido e faltas" do painel (frente G3): só dados reais.
 * O sinal soma deposit_amount_cents dos pagamentos pagos (menos o estornado),
 * conta os agendamentos distintos, e as faltas vêm de appointments no_show.
 * Quem não é o dono principal não vê o card (a RLS daria R$ 0,00 falso);
 * leitura que falha mostra o erro com "Tentar de novo", nunca R$ 0,00.
 */
const estado = vi.hoisted(() => ({
  dono: true as boolean | null,
  falhaDono: false,
  pagamentos: [] as Array<Record<string, unknown>>,
  falhaPagamentos: false,
  faltas: 0,
  filtros: [] as Array<[string, unknown[]]>,
  paginasLidas: 0,
  aoLerPagina: null as null | ((n: number) => void),
}));

// cadeia do supabase-js simulada: guarda os filtros e, como o PostgREST,
// devolve as linhas da janela de paid_at (gte/lte), em ordem (paid_at, id),
// depois do cursor (.or) e até o .limit()
type Pedido = {
  desde: string | null;
  ate: string | null;
  cursor: { paidAt: string; id: string } | null;
  limite: number | null;
};
function cadeia(resposta: (pedido: Pedido) => unknown) {
  const alvo: Record<string, unknown> = {};
  const pedido: Pedido = { desde: null, ate: null, cursor: null, limite: null };
  for (const m of ["select", "eq", "not", "in", "order"]) {
    alvo[m] = (...args: unknown[]) => {
      estado.filtros.push([m, args]);
      return alvo;
    };
  }
  alvo.gte = (coluna: string, valor: string) => {
    estado.filtros.push(["gte", [coluna, valor]]);
    // a 1ª é o início da janela; a do cursor repete paid_at e não o alarga
    if (pedido.desde === null || valor > pedido.desde) pedido.desde = valor;
    return alvo;
  };
  alvo.lte = (coluna: string, valor: string) => {
    estado.filtros.push(["lte", [coluna, valor]]);
    pedido.ate = valor;
    return alvo;
  };
  alvo.or = (expr: string) => {
    estado.filtros.push(["or", [expr]]);
    const m = /^paid_at\.gt\."([^"]+)",and\(paid_at\.eq\."[^"]+",id\.gt\.(.+)\)$/.exec(expr);
    if (m) pedido.cursor = { paidAt: m[1], id: m[2] };
    return alvo;
  };
  alvo.limit = (n: number) => {
    estado.filtros.push(["limit", [n]]);
    pedido.limite = n;
    return alvo;
  };
  alvo.then = (ok: (v: unknown) => unknown) => Promise.resolve(resposta(pedido)).then(ok);
  return alvo;
}

// cada linha ganha id e paid_at estáveis (os da própria linha; senão, pela
// posição original e ontem, dentro da janela)
const ONTEM = new Date(Date.now() - 86_400_000).toISOString();
const completa = (linhas: Array<Record<string, unknown>>) =>
  linhas.map((p, i) => ({
    id: String(p.id ?? `p${String(i).padStart(5, "0")}`),
    paid_at: String(p.paid_at ?? ONTEM),
    ...p,
  })) as Array<Record<string, unknown> & { id: string; paid_at: string }>;

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: async () =>
      estado.falhaDono
        ? { data: null, error: { message: "x" } }
        : { data: estado.dono, error: null },
    from: (tabela: string) =>
      tabela === "customer_payments"
        ? cadeia(({ desde, ate, cursor, limite }) => {
            if (estado.falhaPagamentos) return { data: null, error: { message: "x" } };
            const chave = (p: { paid_at: string; id: string }) => `${p.paid_at}|${p.id}`;
            const ordenadas = completa(estado.pagamentos)
              .filter((p) => (!desde || p.paid_at >= desde) && (!ate || p.paid_at <= ate))
              .sort((a, b) => chave(a).localeCompare(chave(b)));
            const depois = cursor
              ? ordenadas.filter((p) => chave(p) > `${cursor.paidAt}|${cursor.id}`)
              : ordenadas;
            const pagina = limite == null ? depois : depois.slice(0, limite);
            estado.paginasLidas += 1;
            estado.aoLerPagina?.(estado.paginasLidas);
            return { data: pagina, error: null };
          })
        : cadeia(() => ({ count: estado.faltas, error: null })),
  },
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));

const { SinalEFaltas } = await import("@/components/admin/sinal-e-faltas");

let qcAtual: QueryClient;
function renderizar() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qcAtual = qc;
  return render(
    <QueryClientProvider client={qc}>
      <SinalEFaltas shopId="shop-1" userId="dona-1" dias={30} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  estado.dono = true;
  estado.falhaDono = false;
  estado.pagamentos = [];
  estado.falhaPagamentos = false;
  estado.faltas = 0;
  estado.filtros = [];
  estado.paginasLidas = 0;
  estado.aoLerPagina = null;
});
afterEach(cleanup);

describe("SinalEFaltas", () => {
  it("dona: soma o sinal pago (menos o estornado), conta agendamentos distintos e as faltas", async () => {
    estado.pagamentos = [
      { deposit_amount_cents: 3000, refunded_cents: 0, appointment_id: "a1" },
      { deposit_amount_cents: 2000, refunded_cents: 500, appointment_id: "a2" },
      { deposit_amount_cents: 1000, refunded_cents: null, appointment_id: "a2" },
    ];
    estado.faltas = 2;
    renderizar();
    expect(await screen.findByText("R$ 55,00")).toBeTruthy();
    expect(screen.getByText("Sinal e faltas")).toBeTruthy();
    expect(screen.getByText("2 agendamentos com sinal pago")).toBeTruthy();
    expect(screen.getByText("2")).toBeTruthy();
    expect(screen.getByText("Últimos 30 dias.")).toBeTruthy();
    // só pagamentos de sinal, pagos, da Stripe; faltas = no_show
    expect(estado.filtros).toContainEqual(["not", ["deposit_amount_cents", "is", null]]);
    expect(estado.filtros).toContainEqual(["in", ["status", ["PAID", "PARTIALLY_REFUNDED"]]]);
    expect(estado.filtros).toContainEqual(["eq", ["provider", "STRIPE"]]);
    expect(estado.filtros).toContainEqual(["eq", ["status", "no_show"]]);
  });

  it("vazio: diz que não houve sinal e leva a configurar", async () => {
    renderizar();
    expect(await screen.findByText(/Nenhum sinal recebido no período/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Configurar o sinal" }).getAttribute("href")).toBe(
      "/admin/configuracoes/recebimentos",
    );
    expect(screen.getByText("0 agendamentos com sinal pago")).toBeTruthy();
  });

  it("sinal estornado por inteiro não conta como valor nem como agendamento com sinal", async () => {
    estado.pagamentos = [
      { deposit_amount_cents: 3000, refunded_cents: 3000, appointment_id: "a1" },
      { deposit_amount_cents: 2000, refunded_cents: 0, appointment_id: "a2" },
    ];
    renderizar();
    expect(await screen.findByText("R$ 20,00")).toBeTruthy();
    expect(screen.getByText("1 agendamento com sinal pago")).toBeTruthy();
  });

  it("quem não é o dono principal não vê o card (nada de R$ 0,00 falso)", async () => {
    estado.dono = false;
    const { container } = renderizar();
    // nem o título com o esqueleto de carregamento aparece enquanto confere
    expect(screen.queryByText("Sinal e faltas")).toBeNull();
    await vi.waitFor(() => expect(container.textContent).toBe(""));
    expect(screen.queryByText(/Sinal recebido/)).toBeNull();
  });

  it("leitura que falha: erro com tentar de novo, nunca R$ 0,00", async () => {
    estado.falhaPagamentos = true;
    renderizar();
    expect(await screen.findByText("Não foi possível carregar os sinais")).toBeTruthy();
    expect(screen.queryByText("R$ 0,00")).toBeNull();
    estado.falhaPagamentos = false;
    estado.pagamentos = [{ deposit_amount_cents: 1500, refunded_cents: 0, appointment_id: "a1" }];
    await userEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("R$ 15,00")).toBeTruthy();
  });

  it("falha ao conferir o acesso: o card não aparece (nem com erro)", async () => {
    estado.falhaDono = true;
    const { container } = renderizar();
    await vi.waitFor(() => expect(estado.filtros.length).toBe(0));
    await new Promise((r) => setTimeout(r, 50));
    expect(container.textContent).toBe("");
    expect(screen.queryByText("Sinal e faltas")).toBeNull();
  });

  it("autorizado e depois a reconferência falha ou nega: o card some e os números saem do cache", async () => {
    estado.pagamentos = [{ deposit_amount_cents: 2500, refunded_cents: 0, appointment_id: "a1" }];
    const { container } = renderizar();
    expect(await screen.findByText("R$ 25,00")).toBeTruthy();
    // a reconferência falha (o "sim" antigo continua guardado no react-query)
    estado.falhaDono = true;
    await qcAtual.invalidateQueries({ queryKey: ["painel-sinal-e-faltas-dono"] });
    await vi.waitFor(() => expect(container.textContent).toBe(""));
    expect(qcAtual.getQueryData(["painel-sinal-e-faltas", "shop-1", 30])).toBeUndefined();
    // e se a reconferência disser que não é mais o dono, também some
    estado.falhaDono = false;
    estado.dono = false;
    await qcAtual.invalidateQueries({ queryKey: ["painel-sinal-e-faltas-dono"] });
    await new Promise((r) => setTimeout(r, 50));
    expect(container.textContent).toBe("");
  });

  it("mais de 1000 sinais no período: lê por cursor, página a página, e soma todos", async () => {
    estado.pagamentos = Array.from({ length: 1001 }, (_, i) => ({
      deposit_amount_cents: 100,
      refunded_cents: 0,
      appointment_id: `a${i}`,
    }));
    renderizar();
    expect(await screen.findByText("R$ 1.001,00")).toBeTruthy();
    expect(screen.getByText("1001 agendamentos com sinal pago")).toBeTruthy();
    // a 2ª página começa depois do último id lido; termina na página vazia
    // a 2ª página começa depois do último (paid_at, id) lido
    expect(estado.filtros).toContainEqual([
      "or",
      [`paid_at.gt."${ONTEM}",and(paid_at.eq."${ONTEM}",id.gt.p00999)`],
    ]);
  });

  it("um sinal pago durante a leitura, com id menor que o cursor, não some nem entra pela metade", async () => {
    estado.pagamentos = Array.from({ length: 1001 }, (_, i) => ({
      id: `p${String(i).padStart(5, "0")}`,
      deposit_amount_cents: 100,
      refunded_cents: 0,
      appointment_id: `a${i}`,
    }));
    // depois da 1ª página entra um sinal novo com id "menor" que o cursor: foi
    // pago agora, depois do teto da janela, e fica para a próxima atualização
    estado.aoLerPagina = (n) => {
      if (n === 1) {
        estado.pagamentos = [
          ...estado.pagamentos,
          {
            id: "a00000",
            paid_at: new Date(Date.now() + 1000).toISOString(),
            deposit_amount_cents: 5000,
            refunded_cents: 0,
            appointment_id: "novo",
          },
        ];
      }
    };
    renderizar();
    expect(await screen.findByText("R$ 1.001,00")).toBeTruthy();
    expect(screen.getByText("1001 agendamentos com sinal pago")).toBeTruthy();
    // na próxima atualização (com o relógio já depois do pagamento) ele
    // aparece inteiro
    estado.aoLerPagina = null;
    estado.pagamentos = estado.pagamentos.map((p) =>
      p.id === "a00000" ? { ...p, paid_at: new Date(Date.now() - 10).toISOString() } : p,
    );
    await qcAtual.invalidateQueries({ queryKey: ["painel-sinal-e-faltas"] });
    expect(await screen.findByText("R$ 1.051,00")).toBeTruthy();
  });

  it("um pagamento que sai entre as páginas não faz pular nem repetir os seguintes", async () => {
    estado.pagamentos = Array.from({ length: 1001 }, (_, i) => ({
      id: `p${String(i).padStart(5, "0")}`,
      deposit_amount_cents: 100,
      refunded_cents: 0,
      appointment_id: `a${i}`,
    }));
    // depois da 1ª página, sai um pagamento já lido (antes do cursor): por
    // posição, o último seria pulado; por cursor, nada se perde
    estado.aoLerPagina = (n) => {
      if (n === 1) estado.pagamentos = estado.pagamentos.filter((p) => p.id !== "p00005");
    };
    renderizar();
    expect(await screen.findByText("R$ 1.001,00")).toBeTruthy();
    expect(screen.getByText("1001 agendamentos com sinal pago")).toBeTruthy();
  });

  it("pagamento sem agendamento não entra no sinal; a janela fecha em agora", async () => {
    estado.pagamentos = [
      { deposit_amount_cents: 3000, refunded_cents: 0, appointment_id: null },
      { deposit_amount_cents: 2000, refunded_cents: 0, appointment_id: "a1" },
    ];
    renderizar();
    expect(await screen.findByText("R$ 20,00")).toBeTruthy();
    expect(screen.getByText("1 agendamento com sinal pago")).toBeTruthy();
    expect(estado.filtros).toContainEqual(["not", ["appointment_id", "is", null]]);
    // limite superior da janela nas duas leituras (o mesmo "agora")
    const tetoPagamento = estado.filtros.find(([m, a]) => m === "lte" && a[0] === "paid_at");
    const tetoFaltas = estado.filtros.find(([m, a]) => m === "lte" && a[0] === "starts_at");
    expect(tetoPagamento).toBeTruthy();
    expect(tetoPagamento?.[1][1]).toBe(tetoFaltas?.[1][1]);
  });
});
