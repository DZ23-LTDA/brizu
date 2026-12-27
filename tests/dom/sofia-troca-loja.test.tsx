import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Ctx = { kind: string; role: string; shopId: string | null };

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  shop: { id: "shop-a" } as { id: string } | null,
  // loja dona da thread aberta (null = conversa geral, sem loja)
  lojaDaThread: "shop-a" as string | null,
  ativo: null as unknown,
  contextos: [] as unknown[],
  idsDoChat: [] as string[],
  corpoDoChat: null as null | (() => Record<string, unknown>),
  leituras: 0,
  enviados: [] as unknown[],
  // segura a resposta do histórico (para testar envio durante o carregamento)
  soltarHistorico: null as null | (() => void),
}));

// a tela de verdade só monta com a chave ligada; este teste cobre o comportamento dela
vi.mock("@/lib/sofia/sofia-telas-internas", () => ({ TELAS_INTERNAS_DA_SOFIA_LIBERADAS: true }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return { ...opcoes, useParams: () => ({ threadId: "thread-1" }) };
  },
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: mocks.shop, loading: false }),
}));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({ active: mocks.ativo, contexts: mocks.contextos }),
}));
vi.mock("@tanstack/react-start", () => ({
  useServerFn: () => () => {
    mocks.leituras++;
    const resposta = [{ id: "m1", role: "assistant", parts: [{ type: "text", text: "da A" }] }];
    if (mocks.soltarHistorico !== null) {
      return new Promise((ok) => {
        mocks.soltarHistorico = () => ok(resposta);
      });
    }
    return Promise.resolve(resposta);
  },
}));
vi.mock("@/lib/sofia/sofia-threads.functions", () => ({ getSofiaThreadMessages: () => {} }));
vi.mock("@/lib/sofia/sofia-acao-agenda.functions", () => ({
  confirmarAcaoSofia: () => {},
  cancelarAcaoSofiaFn: () => {},
}));
vi.mock("@/lib/sofia/sofia-envio-whatsapp.functions", () => ({
  confirmarEnvioWhatsappSofia: () => {},
  cancelarEnvioWhatsappSofia: () => {},
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: () => Promise.resolve({ data: { session: { access_token: "t" } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
    from: () => {
      const q = {
        select: () => q,
        eq: () => q,
        maybeSingle: () => Promise.resolve({ data: { shop_id: mocks.lojaDaThread }, error: null }),
      };
      return q;
    },
  },
}));
vi.mock("ai", () => ({
  DefaultChatTransport: class {
    constructor(op: {
      prepareSendMessagesRequest: (p: { messages: unknown[] }) => { body: Record<string, unknown> };
    }) {
      // "antiga" é o histórico da tela: o servidor o lê do banco
      mocks.corpoDoChat = () =>
        op.prepareSendMessagesRequest({ messages: ["antiga", "nova"] }).body;
    }
  },
}));
vi.mock("@ai-sdk/react", () => ({
  useChat: ({ id }: { id: string }) => {
    mocks.idsDoChat.push(id);
    return {
      messages: [],
      sendMessage: (m: unknown) => mocks.enviados.push(m),
      status: "ready",
      setMessages: vi.fn(),
      error: null,
    };
  },
}));

// jsdom não implementa scrollTo
Element.prototype.scrollTo = () => {};

await import("@/routes/_authenticated/admin/sofia.$threadId");

function montar() {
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

// contexto ativo de OUTRA loja (dona em X); nas lojas A e B a pessoa é recepção
const CONTEXTOS_PADRAO: Ctx[] = [
  { kind: "admin", role: "owner", shopId: "shop-x" },
  { kind: "admin", role: "reception", shopId: "shop-a" },
  { kind: "admin", role: "reception", shopId: "shop-b" },
];

beforeEach(() => {
  mocks.ativo = { kind: "admin", role: "owner", shopId: "shop-x" };
  mocks.contextos = CONTEXTOS_PADRAO;
  mocks.leituras = 0;
  mocks.enviados = [];
  mocks.soltarHistorico = null;
});
afterEach(cleanup);

describe("Sofia na troca de loja", () => {
  it("conversa da A: na B não lê o histórico, avisa, bloqueia o envio e limpa o rascunho", async () => {
    mocks.shop = { id: "shop-a" };
    mocks.lojaDaThread = "shop-a";
    const { rerender } = montar();
    await waitFor(() => expect(mocks.leituras).toBe(1));
    expect(mocks.idsDoChat.at(-1)).toBe("shop-a:thread-1");
    // loja e papel enviados ao chat são os da loja da tela (recepção na A), não os do contexto X
    expect(mocks.corpoDoChat!()).toMatchObject({
      messages: ["nova"],
      shopId: "shop-a",
      context: "reception",
    });

    fireEvent.change(screen.getByPlaceholderText(/pergunte algo/i), {
      target: { value: "texto digitado na A" },
    });

    mocks.shop = { id: "shop-b" };
    rerender();
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toMatch(/outro estabelecimento/i),
    );
    expect(mocks.leituras).toBe(1);
    const campo = screen.getByPlaceholderText(/pergunte algo/i) as HTMLInputElement;
    expect(campo.value).toBe("");
    expect(campo.disabled).toBe(true);
    fireEvent.submit(campo.closest("form")!);
    expect(mocks.enviados).toHaveLength(0);
  });

  it("conversa de plataforma (sem loja) não abre na tela de uma loja", async () => {
    mocks.shop = { id: "shop-b" };
    mocks.lojaDaThread = null;
    montar();
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toMatch(/outro estabelecimento/i),
    );
    expect(mocks.leituras).toBe(0);
  });
  it("papel da loja por precedência fixa: dona vence profissional, mesmo com plataforma na lista", async () => {
    mocks.shop = { id: "shop-a" };
    mocks.lojaDaThread = "shop-a";
    mocks.ativo = { kind: "professional", role: "professional", shopId: "shop-a" };
    mocks.contextos = [
      { kind: "platform", role: "super_admin", shopId: null },
      { kind: "professional", role: "professional", shopId: "shop-a" },
      { kind: "admin", role: "owner", shopId: "shop-a" },
    ];
    montar();
    await waitFor(() => expect(mocks.leituras).toBe(1));
    expect(mocks.corpoDoChat!()).toMatchObject({ shopId: "shop-a", context: "owner" });
  });

  it("quem é só cliente da loja vai ao chat como cliente, nunca como equipe", async () => {
    mocks.shop = { id: "shop-a" };
    mocks.lojaDaThread = "shop-a";
    mocks.ativo = { kind: "customer", role: "customer", shopId: "shop-a" };
    mocks.contextos = [{ kind: "customer", role: "customer", shopId: "shop-a" }];
    montar();
    await waitFor(() => expect(mocks.leituras).toBe(1));
    expect(mocks.corpoDoChat!()).toMatchObject({ context: "customer" });
  });
  it("só com contexto de plataforma (sem loja): pede a loja e não carrega nada", async () => {
    mocks.shop = null;
    mocks.lojaDaThread = null;
    mocks.ativo = { kind: "platform", role: "super_admin", shopId: null };
    mocks.contextos = [{ kind: "platform", role: "super_admin", shopId: null }];
    montar();
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toMatch(/escolha o estabelecimento/i),
    );
    expect(mocks.leituras).toBe(0);
  });
  it("sem loja e sem plataforma: pede a loja e não carrega nada", async () => {
    mocks.shop = null;
    mocks.lojaDaThread = null;
    mocks.contextos = CONTEXTOS_PADRAO;
    montar();
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toMatch(/escolha o estabelecimento/i),
    );
    expect(mocks.leituras).toBe(0);
  });
  it("conversa de plataforma não abre na tela da loja, mesmo com plataforma ativa", async () => {
    mocks.shop = { id: "shop-a" };
    mocks.lojaDaThread = null;
    mocks.ativo = { kind: "platform", role: "super_admin", shopId: null };
    mocks.contextos = [
      { kind: "platform", role: "super_admin", shopId: null },
      { kind: "admin", role: "owner", shopId: "shop-a" },
    ];
    montar();
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toMatch(/outro estabelecimento/i),
    );
    expect(mocks.leituras).toBe(0);
  });
  it("não envia enquanto o histórico ainda está carregando", async () => {
    mocks.shop = { id: "shop-a" };
    mocks.lojaDaThread = "shop-a";
    mocks.soltarHistorico = () => {};
    montar();
    await waitFor(() => expect(mocks.leituras).toBe(1));
    const campo = screen.getByPlaceholderText(/pergunte algo/i) as HTMLInputElement;
    expect(campo.disabled).toBe(true);
    fireEvent.change(campo, { target: { value: "cedo demais" } });
    fireEvent.submit(campo.closest("form")!);
    expect(mocks.enviados).toHaveLength(0);
    // o histórico chega: aí libera
    mocks.soltarHistorico!();
    await waitFor(() =>
      expect((screen.getByPlaceholderText(/pergunte algo/i) as HTMLInputElement).disabled).toBe(
        false,
      ),
    );
  });
});
