// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { bancoDeConversas, type ConversaFalsa } from "../support/conversas-falsas";

// Loja movimentada: mais conversas abertas do que a primeira janela. Antes, da
// 201ª em diante (a mais antiga sem resposta) não se chegava.

const mocks = vi.hoisted(() => ({
  loja: { id: "loja-a", timezone: "America/Sao_Paulo" },
  busca: {} as { aba?: "fila" },
  navegar: vi.fn(),
  banco: null as null | ReturnType<typeof import("../support/conversas-falsas").bancoDeConversas>,
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: Record<string, unknown>) => ({
    options: opcoes,
    useSearch: () => mocks.busca,
    useNavigate: () => mocks.navegar,
  }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => vi.fn() }));
vi.mock("@/lib/atendimento/whatsapp-inbox.functions", () => ({
  sendWhatsAppReply: vi.fn(),
  markConversationRead: vi.fn(),
}));
vi.mock("@/lib/atendimento/contact-ai.functions", () => ({ analyzeContactAI: vi.fn() }));
vi.mock("@/lib/atendimento/conversation-handoff.functions", () => ({
  assumeConversation: vi.fn(),
  releaseConversation: vi.fn(),
}));
vi.mock("@/lib/atendimento/conversation-copilot.functions", () => ({
  suggestConversationReply: vi.fn(),
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "user-1" } }) }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: mocks.loja, loading: false }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));
vi.mock("@/components/admin/atendimento/Customer360", () => ({ Customer360: () => null }));
vi.mock("@/components/admin/atendimento/ChatWindow", () => ({ ChatWindow: () => null }));
vi.mock("@/integrations/supabase/client", () => {
  const canal = { on: () => canal, subscribe: () => canal };
  return {
    supabase: {
      from: () => mocks.banco!.consulta(),
      channel: () => canal,
      removeChannel: vi.fn(),
    },
  };
});

const { Route } = await import("@/routes/_authenticated/admin/atendimento");
const Pagina = (Route as unknown as { options: { component: ComponentType } }).options.component;

const AGORA = Date.parse("2026-12-14T15:00:00Z");
const hora = (segundos: number) => new Date(AGORA + segundos * 1000).toISOString();
const conversa = (i: number, loja = "loja-a"): ConversaFalsa => ({
  id: `${loja}-${String(i).padStart(4, "0")}`,
  shop_id: loja,
  phone: `5561900000${String(i).padStart(3, "0")}`,
  contact_name: `Contato ${String(i).padStart(3, "0")}`,
  status: "open",
  assigned_to: null,
  last_message_at: hora(-i * 60),
  updated_at: hora(-i * 60),
  unread_count: 0,
});
const linha = (i: number) => mocks.banco!.linhas.find((c) => c.id === conversa(i).id)!;
const aba = (nome: string | RegExp) => {
  const t = screen.getByRole("tab", { name: nome });
  fireEvent.mouseDown(t);
  fireEvent.click(t);
};

const passar = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
/** o react-query avisa a tela num temporizador a mais */
const assentar = async (ms = 0) => {
  await passar(ms);
  await passar(1);
};
/** Com centenas de linhas, getByRole("button", { name }) calcula o nome de todos os
 *  botões da fila e leva segundos. Acha pelo texto e confere papel, nome acessível e
 *  visibilidade só ali, onde o botão está. */
const botao = (nome: string | RegExp) => {
  const el = screen.queryByText(nome, { selector: "button" });
  return el && within(el.parentElement!).getByRole("button", { name: nome });
};
const botaoMais = () => botao("Carregar mais conversas");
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
  vi.setSystemTime(AGORA);
  Element.prototype.scrollIntoView = () => {};
  mocks.loja = { id: "loja-a", timezone: "America/Sao_Paulo" };
  mocks.busca = {};
  mocks.navegar.mockClear();
  mocks.banco = bancoDeConversas();
  mocks.banco.linhas = Array.from({ length: 450 }, (_, i) => conversa(i + 1));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Atendimento aberto pelo aviso do sino", () => {
  const selecionada = () => screen.getByRole("tab", { selected: true }).textContent;

  it("abre nas conversas que ninguém assumiu; trocar de aba limpa o endereço", async () => {
    mocks.banco!.linhas = [conversa(1), { ...conversa(2), assigned_to: "user-1" }];
    mocks.busca = { aba: "fila" };
    montar();
    await assentar();
    expect(selecionada()).toBe("Fila (1)");
    expect(screen.getByText("Contato 001")).toBeTruthy();
    expect(screen.queryByText("Contato 002")).toBeNull();

    aba("Todos (2)");
    await assentar();
    expect(selecionada()).toBe("Todos (2)");
    const { search } = mocks.navegar.mock.calls[0]![0];
    expect(search({ aba: "fila", conversation: "c" })).toEqual({ conversation: "c" });
  });

  it("com a tela já aberta em Todos, o aviso leva para a fila", async () => {
    const { rerender } = montar();
    await assentar();
    expect(selecionada()).toContain("Todos");
    mocks.busca = { aba: "fila" };
    rerender();
    await assentar();
    expect(selecionada()).toContain("Fila");
  });
});

describe("Atendimento: fila com mais de 200 conversas", () => {
  it("carrega mais de 200 em 200 até a mais antiga, com o total certo nas abas", async () => {
    montar();
    await assentar();
    expect(screen.getByRole("tab", { name: "Todos (450)" })).toBeTruthy();
    expect(screen.queryByText("Contato 201")).toBeNull();

    fireEvent.click(botaoMais()!);
    await assentar();
    expect(screen.getByText("Contato 400")).toBeTruthy();

    fireEvent.click(botaoMais()!);
    await assentar();
    expect(screen.getByText("Contato 450")).toBeTruthy();
    expect(botaoMais()).toBeNull();
  });

  it("as abas leem no servidor: acham a minha que está além da janela", async () => {
    linha(430).assigned_to = "user-1";
    montar();
    await assentar();
    expect(screen.getByRole("tab", { name: "Meus (1)" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Fila (449)" })).toBeTruthy();

    aba("Meus (1)");
    await assentar();
    expect(screen.getByText("Contato 430")).toBeTruthy();
    expect(screen.queryByText("Contato 001")).toBeNull();
    expect(botaoMais()).toBeNull();
  });

  it("a cada 8 s vêm só as mudanças: conversa nova entra e a fechada sai", async () => {
    montar();
    await assentar();
    mocks.banco!.leituras = [];
    linha(2).status = "closed";
    linha(2).updated_at = hora(1);
    mocks.banco!.linhas.push({ ...conversa(999), last_message_at: hora(2), updated_at: hora(2) });
    await assentar(8000);

    expect(screen.getByText("Contato 999")).toBeTruthy();
    expect(screen.queryByText("Contato 002")).toBeNull();
    // nenhuma releitura da janela: mudanças e, no máximo, a vaga pelo cursor
    expect(mocks.banco!.leituras.every((l) => !!l.desde || l.cursor)).toBe(true);
  });

  it("corrida: carregar mais com uma atualização no ar não perde nem repete", async () => {
    montar();
    await assentar();
    // a atualização dos 8 s fica presa; a pessoa clica em Carregar mais
    linha(300).last_message_at = hora(5);
    linha(300).updated_at = hora(5);
    mocks.banco!.segurar = (l) => !!l.desde;
    await passar(8000);
    expect(mocks.banco!.presas.length).toBeGreaterThan(0);
    mocks.banco!.segurar = null;
    fireEvent.click(botaoMais()!);
    await assentar();
    // a resposta velha chega depois: não pode desfazer o que a nova leu
    mocks.banco!.soltar();
    await assentar();

    expect(screen.getAllByText("Contato 300")).toHaveLength(1);
    expect(screen.getByText("Contato 399")).toBeTruthy();
    expect(screen.queryByText("Contato 401")).toBeNull();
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

  it("busca: achados de uma aba não aparecem na outra enquanto a nova não responde", async () => {
    linha(430).assigned_to = "user-1";
    montar();
    await assentar();
    buscar("contato 40");
    await assentar(300);
    expect(screen.getByText("Contato 400")).toBeTruthy();

    mocks.banco!.segurar = () => true;
    aba("Meus (1)");
    await assentar();
    expect(screen.queryByText("Contato 400")).toBeNull();
    expect(screen.getByText("Carregando conversas…")).toBeTruthy();
  });

  it("contagem que falha não vira zero nas abas", async () => {
    mocks.banco!.falhar = true;
    montar();
    await assentar();
    expect(screen.getByRole("tab", { name: "Todos" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Todos (0)" })).toBeNull();
  });

  it("troca de loja: a janela volta ao começo, e também ao voltar", async () => {
    mocks.banco!.linhas.push(...Array.from({ length: 250 }, (_, i) => conversa(i + 1, "loja-b")));
    const tela = montar();
    await assentar();
    fireEvent.click(botaoMais()!);
    await assentar();

    mocks.loja = { id: "loja-b", timezone: "America/Sao_Paulo" };
    tela.rerender();
    await assentar();
    expect(screen.getByRole("tab", { name: "Todos (250)" })).toBeTruthy();

    mocks.loja = { id: "loja-a", timezone: "America/Sao_Paulo" };
    tela.rerender();
    await assentar(8000);
    fireEvent.click(botaoMais()!);
    await assentar();
    expect(screen.getByText("Contato 400")).toBeTruthy();
    expect(screen.queryByText("Contato 401")).toBeNull();
  });

  it("se carregar mais falha, a lista continua e o erro aparece", async () => {
    montar();
    await assentar();
    mocks.banco!.falhar = (l) => l.cursor;
    fireEvent.click(botaoMais()!);
    await assentar();

    expect(screen.getByText("Contato 001")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("Não foi possível carregar");

    mocks.banco!.falhar = false;
    fireEvent.click(botao(/tentar de novo/i)!);
    await assentar();
    expect(screen.getByText("Contato 400")).toBeTruthy();
  });

  it("falha na primeira leitura avisa, sem dizer que não há conversa", async () => {
    mocks.banco!.falhar = true;
    montar();
    await assentar();
    expect(screen.getByRole("alert").textContent).toContain(
      "Não foi possível carregar as conversas.",
    );
    expect(screen.queryByText("Nenhuma conversa encontrada")).toBeNull();

    mocks.banco!.falhar = false;
    fireEvent.click(botao(/tentar de novo/i)!);
    await assentar();
    expect(screen.getByText("Contato 001")).toBeTruthy();
  });
});
