// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Abrir a conversa marca como lida até a ÚLTIMA MENSAGEM EXIBIDA, e a análise da Sofia volta
 * a ter botão. O que o servidor faz com o pedido é provado em
 * tests/unit/whatsapp-conversa-da-loja.test.ts; aqui, o que a tela manda e quando.
 */
const LOJA = "11111111-1111-4111-8111-111111111111";
const CONV = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const mocks = vi.hoisted(() => ({
  mensagens: [] as Array<{ id: string; created_at: string }>,
  // false: a conversa aberta não é da loja em vigor
  daLoja: true,
  marcar: vi.fn(),
  analisar: vi.fn(),
  erro: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: Record<string, unknown>) => ({
    options: opcoes,
    useSearch: () => ({ conversation: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }),
    useNavigate: () => vi.fn(),
  }),
}));
vi.mock("@tanstack/react-start", () => ({
  useServerFn: (f: { __impl: (...a: unknown[]) => unknown }) => f.__impl,
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "user-1" } }) }));
vi.mock("@/hooks/use-active-shop", () => {
  const shop = { id: "11111111-1111-4111-8111-111111111111" };
  return { useActiveShop: () => ({ shop, loading: false }) };
});
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: mocks.erro, message: vi.fn() } }));
vi.mock("@/lib/atendimento/whatsapp-inbox.functions", () => {
  // referência estável, como a do useServerFn de verdade
  const marcar = (...a: unknown[]) => mocks.marcar(...a);
  return { sendWhatsAppReply: { __impl: vi.fn() }, markConversationRead: { __impl: marcar } };
});
vi.mock("@/lib/atendimento/contact-ai.functions", () => ({
  analyzeContactAI: { __impl: (...a: unknown[]) => mocks.analisar(...a) },
}));
vi.mock("@/lib/atendimento/conversation-handoff.functions", () => ({
  assumeConversation: { __impl: vi.fn() },
  releaseConversation: { __impl: vi.fn() },
}));
vi.mock("@/lib/atendimento/conversation-copilot.functions", () => ({
  suggestConversationReply: { __impl: vi.fn() },
}));
vi.mock("@/components/admin/atendimento/ChatWindow", () => ({ ChatWindow: () => null }));
vi.mock("@/components/admin/atendimento/ConversationList", () => ({
  ConversationList: () => null,
}));
vi.mock("@/integrations/supabase/client", () => {
  const conversa = {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    shop_id: "11111111-1111-4111-8111-111111111111",
    phone: "61999990000",
    contact_name: "Ana",
    client_id: null,
    status: "open",
    last_message_at: "2026-12-09T10:00:00Z",
    unread_count: 1,
  };
  const consulta = (tabela: string) => {
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "in", "order", "or", "is", "gte"]) q[m] = () => q;
    q.limit = async () => ({
      // o banco devolve da mais nova para a mais antiga
      data:
        tabela === "whatsapp_messages"
          ? [...mocks.mensagens].reverse()
          : mocks.daLoja
            ? [conversa]
            : [],
      error: null,
    });
    q.maybeSingle = async () => ({ data: mocks.daLoja ? conversa : null, error: null });
    return q;
  };
  const canal = { on: () => canal, subscribe: () => canal };
  return { supabase: { from: consulta, channel: () => canal, removeChannel: vi.fn() } };
});

const { Route } = await import("@/routes/_authenticated/admin/atendimento");
const Pagina = (Route as unknown as { options: { component: ComponentType } }).options.component;

const M1 = { id: "00000000-0000-4000-8000-000000000001", created_at: "2026-12-09T09:59:00Z" };
const M2 = { id: "00000000-0000-4000-8000-000000000002", created_at: "2026-12-09T10:00:00Z" };
const M3 = { id: "00000000-0000-4000-8000-000000000003", created_at: "2026-12-09T10:01:00Z" };
const pedido = (id: string) => ({
  data: { conversationId: CONV, shopId: LOJA, lastMessageId: id },
});

let qc: QueryClient;
function montar() {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <Pagina />
    </QueryClientProvider>,
  );
}
const lidasDoBanco = () =>
  qc.getQueryData<{ mensagens: unknown[] }>(["atend-msgs", LOJA, CONV])?.mensagens;
const recarregarMensagens = () =>
  act(() => qc.refetchQueries({ queryKey: ["atend-msgs", LOJA, CONV] }));

beforeEach(() => {
  mocks.mensagens = [M1, M2];
  mocks.daLoja = true;
  mocks.marcar.mockReset().mockResolvedValue({ ok: true, lida: true });
  mocks.analisar.mockReset().mockResolvedValue({ ok: true });
  mocks.erro.mockReset();
});
afterEach(cleanup);

describe("Atendimento: marcar como lida", () => {
  it("manda a última mensagem exibida, uma vez, e de novo só quando chega outra", async () => {
    montar();
    await waitFor(() => expect(mocks.marcar).toHaveBeenCalledWith(pedido(M2.id)));
    await recarregarMensagens();
    expect(mocks.marcar).toHaveBeenCalledTimes(1);

    mocks.mensagens = [M1, M2, M3];
    await recarregarMensagens();
    await waitFor(() => expect(mocks.marcar).toHaveBeenLastCalledWith(pedido(M3.id)));
    expect(mocks.marcar).toHaveBeenCalledTimes(2);
    expect(mocks.erro).not.toHaveBeenCalled();
  });

  it("chegou outra no meio (o servidor não zerou): recarrega e marca a nova", async () => {
    mocks.marcar.mockImplementationOnce(async () => {
      mocks.mensagens = [M1, M2, M3];
      return { ok: true, lida: false };
    });
    montar();
    await waitFor(() => expect(mocks.marcar).toHaveBeenLastCalledWith(pedido(M3.id)));
    expect(mocks.marcar).toHaveBeenCalledTimes(2);
  });

  it("sem mensagem exibida, ou com conversa que não é da loja, não marca", async () => {
    mocks.mensagens = [];
    montar();
    await waitFor(() => expect(lidasDoBanco()).toEqual([]));
    expect(mocks.marcar).not.toHaveBeenCalled();
    cleanup();

    mocks.mensagens = [M1];
    mocks.daLoja = false;
    montar();
    await waitFor(() => expect(lidasDoBanco()).toHaveLength(1));
    await waitFor(() => expect(qc.getQueryData(["atend-conv-da-loja", LOJA, CONV])).toBeNull());
    expect(mocks.marcar).not.toHaveBeenCalled();
  });

  it("falhou: avisa", async () => {
    mocks.marcar.mockRejectedValue(new Error("x"));
    montar();
    await waitFor(() =>
      expect(mocks.erro).toHaveBeenCalledWith("Não foi possível marcar a conversa como lida."),
    );
  });
});

describe("Atendimento: atualizar a análise da Sofia", () => {
  const clicar = async () =>
    fireEvent.click(await screen.findByRole("button", { name: "Atualizar a análise da Sofia" }));

  it("o botão pede a análise da conversa aberta, na loja em vigor", async () => {
    montar();
    await clicar();
    await waitFor(() =>
      expect(mocks.analisar).toHaveBeenCalledWith({
        data: { conversation_id: CONV, shop_id: LOJA, force: true },
      }),
    );
    expect(mocks.erro).not.toHaveBeenCalled();
  });

  it.each([
    ["ai_error", "Não foi possível atualizar a análise agora. Tente de novo em dois minutos."],
    ["pedida_ha_pouco", "A análise foi pedida há pouco. Espere dois minutos para pedir de novo."],
    ["no_messages", "Esta conversa ainda não tem mensagens para analisar."],
    ["limite", "aviso que veio do servidor", "aviso que veio do servidor"],
  ])("não deu (%s): diz, em vez de não fazer nada", async (skipped, aviso, doServidor?: string) => {
    mocks.analisar.mockResolvedValue({ ok: false, skipped, aviso: doServidor });
    montar();
    await clicar();
    await waitFor(() => expect(mocks.erro).toHaveBeenCalledWith(aviso));
  });
});
