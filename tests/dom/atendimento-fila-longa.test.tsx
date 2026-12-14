// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Loja movimentada: mais conversas abertas do que a primeira janela. Antes, da
// 201ª em diante (a mais antiga sem resposta) não se chegava.

const mocks = vi.hoisted(() => ({
  loja: { id: "loja-a" },
  convs: [] as Array<Record<string, unknown>>,
  falhar: false,
  falharAcimaDe: 0,
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: Record<string, unknown>) => ({
    options: opcoes,
    useSearch: () => ({}),
    useNavigate: () => vi.fn(),
  }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => vi.fn() }));
vi.mock("@/lib/whatsapp-inbox.functions", () => ({
  sendWhatsAppReply: vi.fn(),
  markConversationRead: vi.fn(),
}));
vi.mock("@/lib/contact-ai.functions", () => ({ analyzeContactAI: vi.fn() }));
vi.mock("@/lib/conversation-handoff.functions", () => ({
  assumeConversation: vi.fn(),
  releaseConversation: vi.fn(),
}));
vi.mock("@/lib/conversation-copilot.functions", () => ({ suggestConversationReply: vi.fn() }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "user-1" } }) }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: mocks.loja, loading: false }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));
vi.mock("@/components/admin/atendimento/Customer360", () => ({ Customer360: () => null }));
vi.mock("@/components/admin/atendimento/ChatWindow", () => ({ ChatWindow: () => null }));
vi.mock("@/integrations/supabase/client", () => {
  function consulta() {
    let loja = "";
    let filtro: [string, string, string] | null = null;
    const q: Record<string, unknown> = {};
    for (const m of ["select", "in", "order", "or"]) q[m] = () => q;
    q.eq = (c: string, v: string) => {
      if (c === "shop_id") loja = v;
      return q;
    };
    q.filter = (c: string, o: string, v: string) => {
      filtro = [c, o, v];
      return q;
    };
    q.maybeSingle = async () => ({ data: null, error: null });
    q.limit = async (n: number) => {
      if (mocks.falhar || (mocks.falharAcimaDe && n > mocks.falharAcimaDe))
        return { data: null, error: { message: "caiu" } };
      const data = mocks.convs
        .filter((c) => c.shop_id === loja)
        .filter((c) => {
          if (!filtro) return true;
          const valor = String(c[filtro[0]] ?? "");
          return filtro[1] === "like"
            ? valor.includes(filtro[2].slice(1, -1))
            : new RegExp(filtro[2], "i").test(valor);
        });
      return { data: data.slice(0, n), error: null };
    };
    return q;
  }
  const canal = { on: () => canal, subscribe: () => canal };
  return { supabase: { from: consulta, channel: () => canal, removeChannel: vi.fn() } };
});

const { Route } = await import("@/routes/_authenticated/admin/atendimento");
const Pagina = (Route as unknown as { options: { component: ComponentType } }).options.component;

const conversa = (i: number, loja = "loja-a") => ({
  id: `${loja}-${i}`,
  shop_id: loja,
  phone: `5561900000${String(i).padStart(3, "0")}`,
  contact_name: `Contato ${String(i).padStart(3, "0")}`,
  status: "open",
  assigned_to: null,
  last_message_at: "2026-12-09T10:00:00Z",
  unread_count: 0,
});

const passar = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
/** o react-query avisa a tela num temporizador a mais */
const assentar = async (ms = 0) => {
  await passar(ms);
  await passar(1);
};
const botaoMais = () => screen.queryByRole("button", { name: "Carregar mais conversas" });
const buscar = (texto: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: "Buscar contato" }), {
    target: { value: texto },
  });

function montar() {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tela = () => (
    <QueryClientProvider client={cliente}>
      <Pagina />
    </QueryClientProvider>
  );
  const r = render(tela());
  return { rerender: () => r.rerender(tela()) };
}

beforeEach(() => {
  vi.useFakeTimers();
  Element.prototype.scrollIntoView = () => {};
  mocks.loja = { id: "loja-a" };
  mocks.falhar = false;
  mocks.falharAcimaDe = 0;
  mocks.convs = Array.from({ length: 450 }, (_, i) => conversa(i + 1));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Atendimento: fila com mais de 200 conversas", () => {
  it("carrega mais de 200 em 200 até a mais antiga, e o contador avisa que há mais", async () => {
    montar();
    await assentar();
    expect(screen.getByRole("tab", { name: "Todos (200+)" })).toBeTruthy();
    expect(screen.queryByText("Contato 201")).toBeNull();

    fireEvent.click(botaoMais()!);
    await assentar();
    expect(screen.getByText("Contato 400")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Todos (400+)" })).toBeTruthy();

    fireEvent.click(botaoMais()!);
    await assentar();
    expect(screen.getByText("Contato 450")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Todos (450)" })).toBeTruthy();
    expect(botaoMais()).toBeNull();
  });

  it("a busca acha a que ainda não foi carregada, pelo nome ou pelo telefone", async () => {
    montar();
    await assentar();
    buscar("contato 450");
    await assentar(300);
    expect(screen.getByText("Contato 450")).toBeTruthy();
    expect(screen.queryByText("Contato 001")).toBeNull();
    expect(botaoMais()).toBeNull();

    buscar("61900000449");
    await assentar(300);
    expect(screen.getByText("Contato 449")).toBeTruthy();

    buscar("ninguém");
    await assentar(300);
    expect(screen.getByText("Nenhuma conversa encontrada")).toBeTruthy();

    buscar("");
    await assentar();
    expect(screen.getByText("Contato 001")).toBeTruthy();
  });

  it("troca de loja: a janela volta ao começo", async () => {
    mocks.convs.push(...Array.from({ length: 250 }, (_, i) => conversa(i + 1, "loja-b")));
    const tela = montar();
    await assentar();
    fireEvent.click(botaoMais()!);
    await assentar();

    mocks.loja = { id: "loja-b" };
    tela.rerender();
    await assentar();
    expect(screen.getByRole("tab", { name: "Todos (200+)" })).toBeTruthy();

    // e ao voltar também: a janela grande não fica guardada
    mocks.loja = { id: "loja-a" };
    tela.rerender();
    await assentar();
    expect(screen.getByRole("tab", { name: "Todos (200+)" })).toBeTruthy();
  });

  it("se a janela maior falha, a lista continua e o erro aparece", async () => {
    montar();
    await assentar();
    mocks.falharAcimaDe = 201;
    fireEvent.click(botaoMais()!);
    await assentar();

    expect(screen.getByText("Contato 001")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("Não foi possível carregar");

    mocks.falharAcimaDe = 0;
    fireEvent.click(screen.getByRole("button", { name: /tentar de novo/i }));
    await assentar();
    expect(screen.getByText("Contato 400")).toBeTruthy();
  });

  it("falha na leitura avisa, sem dizer que não há conversa", async () => {
    mocks.falhar = true;
    montar();
    await assentar();
    expect(screen.getByRole("alert").textContent).toContain(
      "Não foi possível carregar as conversas.",
    );
    expect(screen.queryByText("Nenhuma conversa encontrada")).toBeNull();

    mocks.falhar = false;
    fireEvent.click(screen.getByRole("button", { name: /tentar de novo/i }));
    await assentar();
    expect(screen.getByText("Contato 001")).toBeTruthy();
  });
});
