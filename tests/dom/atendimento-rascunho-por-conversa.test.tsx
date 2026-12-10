import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Defeito achado pela auditoria da dona: ao trocar de conversa na mesma loja,
 * o rascunho acompanhava a troca, e Enviar mandava o texto do cliente A para o
 * cliente B. Respostas atrasadas (sugestão, envio) caíam na conversa aberta.
 */

const LOJA_A = "11111111-1111-4111-8111-111111111111";
const LOJA_B = "22222222-2222-4222-8222-222222222222";
const CONV_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CONV_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function conversa(id: string, nome: string, loja = LOJA_A) {
  return {
    id,
    shop_id: loja,
    phone: "61999990000",
    contact_name: nome,
    client_id: null,
    status: "open",
    pipeline_status: "human_active",
    assigned_to: "user-1",
    last_message_at: "2026-12-09T10:00:00Z",
    unread_count: 0,
  };
}

const mocks = vi.hoisted(() => ({
  shop: { id: "11111111-1111-4111-8111-111111111111" } as { id: string } | null,
  convs: [] as Array<Record<string, unknown>>,
  send: vi.fn(),
  suggest: vi.fn(),
  assume: vi.fn(),
  release: vi.fn(),
  media: vi.fn(),
  aviso: vi.fn(),
  legendaEnviada: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: Record<string, unknown>) => ({
    options: opcoes,
    useSearch: () => ({}),
    useNavigate: () => vi.fn(),
  }),
}));
vi.mock("@tanstack/react-start", () => ({
  useServerFn: (f: { __impl: (...a: unknown[]) => unknown }) => f.__impl,
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "user-1" } }) }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: mocks.shop, loading: false }),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), message: (...a: unknown[]) => mocks.aviso(...a) },
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/whatsapp-inbox.functions", () => ({
  sendWhatsAppReply: { __impl: (...a: unknown[]) => mocks.send(...a) },
  markConversationRead: { __impl: async () => ({ ok: true }) },
}));
vi.mock("@/lib/contact-ai.functions", () => ({ analyzeContactAI: { __impl: vi.fn() } }));
vi.mock("@/lib/conversation-handoff.functions", () => ({
  assumeConversation: { __impl: (...a: unknown[]) => mocks.assume(...a) },
  releaseConversation: { __impl: (...a: unknown[]) => mocks.release(...a) },
}));
vi.mock("@/lib/conversation-copilot.functions", () => ({
  suggestConversationReply: { __impl: (...a: unknown[]) => mocks.suggest(...a) },
}));
vi.mock("@/lib/whatsapp-media.functions", () => ({
  sendWhatsAppMedia: { __impl: (...a: unknown[]) => mocks.media(...a) },
}));
vi.mock("@/lib/media/browser-image-upload", () => ({ prepareBrowserImage: vi.fn() }));
vi.mock("@/components/admin/atendimento/Customer360", () => ({ Customer360: () => null }));
// lista simples: um botão por conversa (a lista real não é o assunto aqui)
vi.mock("@/components/admin/atendimento/ConversationList", () => ({
  ConversationList: (p: {
    conversations: Array<{ id: string; contact_name: string }>;
    onSelect: (id: string) => void;
  }) => (
    <div>
      {p.conversations.map((c) => (
        <button key={c.id} type="button" onClick={() => p.onSelect(c.id)}>
          abrir {c.contact_name}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("@/integrations/supabase/client", () => {
  function consulta(tabela: string) {
    let id: string | null = null;
    let loja: string | null = null;
    const q = {
      select: () => q,
      eq: (c: string, v: string) => {
        if (c === "id") id = v;
        if (c === "shop_id") loja = v;
        return q;
      },
      in: () => q,
      order: () => q,
      limit: async () => ({
        data:
          tabela === "whatsapp_conversations" ? mocks.convs.filter((c) => c.shop_id === loja) : [],
        error: null,
      }),
      maybeSingle: async () => ({
        data: mocks.convs.find((c) => c.id === id && c.shop_id === loja) ?? null,
        error: null,
      }),
    };
    return q;
  }
  const canal = { on: () => canal, subscribe: () => canal };
  return {
    supabase: { from: consulta, channel: () => canal, removeChannel: vi.fn() },
  };
});

const { Route } = await import("@/routes/_authenticated/admin/atendimento");
const Pagina = (Route as unknown as { options: { component: ComponentType } }).options.component;
const { ChatWindow } = await import("@/components/admin/atendimento/ChatWindow");

function adiado<T>() {
  let soltar!: (v: T) => void;
  const promessa = new Promise<T>((ok) => (soltar = ok));
  return { promessa, soltar };
}

let qc: QueryClient;
function montar() {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <Pagina />
    </QueryClientProvider>,
  );
}

const caixa = () => screen.getByPlaceholderText("Digite sua mensagem...") as HTMLInputElement;
async function abrir(nome: string, opcoes: { esperarCaixa?: boolean } = {}) {
  fireEvent.click(await screen.findByRole("button", { name: `abrir ${nome}` }));
  // com um envio em curso a caixa trava (sendPending): aí não dá para esperar
  if (opcoes.esperarCaixa !== false) await waitFor(() => expect(caixa()).not.toBeDisabled());
}
function digitar(texto: string) {
  fireEvent.change(caixa(), { target: { value: texto } });
}
const enviar = () => screen.getByRole("button", { name: "Enviar mensagem" });

beforeEach(() => {
  mocks.shop = { id: LOJA_A };
  mocks.convs = [conversa(CONV_A, "Ana"), conversa(CONV_B, "Bruno")];
  mocks.send.mockReset().mockResolvedValue({ ok: true });
  mocks.suggest.mockReset();
  mocks.assume.mockReset();
  mocks.release.mockReset();
  mocks.media.mockReset();
  mocks.aviso.mockReset();
  mocks.legendaEnviada.mockReset();
});
afterEach(cleanup);

describe("Atendimento: o cenário exato da auditoria da dona", () => {
  it("digitar para A, trocar para B e clicar Enviar: nada sai com o texto de A", async () => {
    montar();
    await abrir("Ana");
    digitar("texto para a Ana");
    await abrir("Bruno");
    // a caixa de B está vazia (no código antigo, o texto de A vinha junto)
    expect(caixa().value).toBe("");
    // clicar Enviar em B (no código antigo, saía o texto de A para B)
    fireEvent.click(enviar());
    fireEvent.keyDown(caixa(), { key: "Enter" });
    await new Promise((r) => setTimeout(r, 50));
    const comTextoDeA = mocks.send.mock.calls.filter(
      (c) => (c[0] as { data: { body: string } }).data.body === "texto para a Ana",
    );
    expect(comTextoDeA).toEqual([]);
    expect(mocks.send).not.toHaveBeenCalled();
  });
});

describe("Atendimento: um rascunho por conversa", () => {
  it("texto digitado em A não aparece em B, e volta quando se reabre A", async () => {
    montar();
    await abrir("Ana");
    digitar("oi Ana");
    await abrir("Bruno");
    expect(caixa().value).toBe("");
    await abrir("Ana");
    expect(caixa().value).toBe("oi Ana");
  });

  it("Enviar em B manda o texto de B para B (nunca o de A)", async () => {
    montar();
    await abrir("Ana");
    digitar("texto da Ana");
    await abrir("Bruno");
    digitar("texto do Bruno");
    await waitFor(() => expect(enviar()).not.toBeDisabled());
    fireEvent.click(enviar());
    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
    expect(mocks.send.mock.calls[0]![0].data).toMatchObject({
      conversationId: CONV_B,
      shopId: LOJA_A,
      body: "texto do Bruno",
    });
  });

  it("sugestão atrasada pedida em A não aparece em B; fica em A", async () => {
    const pedido = adiado<{ ok: true; suggestion: string }>();
    mocks.suggest.mockReturnValue(pedido.promessa);
    montar();
    await abrir("Ana");
    fireEvent.click(screen.getByRole("button", { name: /sugerir resposta/i }));
    await waitFor(() => expect(mocks.suggest).toHaveBeenCalledTimes(1));
    expect(mocks.suggest.mock.calls[0]![0].data).toMatchObject({ conversationId: CONV_A });
    await abrir("Bruno");
    await act(async () => pedido.soltar({ ok: true, suggestion: "Olá, Ana!" }));
    expect(caixa().value).toBe("");
    await abrir("Ana");
    expect(caixa().value).toBe("Olá, Ana!");
  });

  it("sugestão atrasada não sobrescreve o que foi digitado em A depois do pedido", async () => {
    const pedido = adiado<{ ok: true; suggestion: string }>();
    mocks.suggest.mockReturnValue(pedido.promessa);
    montar();
    await abrir("Ana");
    fireEvent.click(screen.getByRole("button", { name: /sugerir resposta/i }));
    digitar("já escrevi");
    await act(async () => pedido.soltar({ ok: true, suggestion: "Olá, Ana!" }));
    expect(caixa().value).toBe("já escrevi");
  });

  it("envio atrasado de A não apaga o que está sendo digitado para B; apaga o de A", async () => {
    const envio = adiado<{ ok: true }>();
    mocks.send.mockReturnValue(envio.promessa);
    montar();
    await abrir("Ana");
    digitar("para Ana");
    await waitFor(() => expect(enviar()).not.toBeDisabled());
    fireEvent.click(enviar());
    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
    await abrir("Bruno", { esperarCaixa: false });
    // o envio de A ainda está em curso: a caixa trava, então o texto de B entra
    // depois que ele termina
    await act(async () => envio.soltar({ ok: true }));
    await waitFor(() => expect(caixa()).not.toBeDisabled());
    digitar("para Bruno");
    expect(caixa().value).toBe("para Bruno");
    await abrir("Ana");
    expect(caixa().value).toBe("");
  });

  it("envio atrasado de A com B já digitado: B fica intacto", async () => {
    const envio = adiado<{ ok: true }>();
    mocks.send.mockReturnValue(envio.promessa);
    montar();
    await abrir("Bruno");
    digitar("rascunho do Bruno");
    await abrir("Ana");
    digitar("para Ana");
    await waitFor(() => expect(enviar()).not.toBeDisabled());
    fireEvent.click(enviar());
    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
    await act(async () => envio.soltar({ ok: true }));
    await abrir("Bruno");
    expect(caixa().value).toBe("rascunho do Bruno");
  });

  it("assumir e devolver levam a conversa do clique", async () => {
    mocks.convs = [
      { ...conversa(CONV_A, "Ana"), pipeline_status: "bot_active", assigned_to: null },
      conversa(CONV_B, "Bruno"),
    ];
    mocks.assume.mockResolvedValue({ ok: true });
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "abrir Ana" }));
    const assumir = await screen.findByRole("button", { name: /assumir/i });
    await waitFor(() => expect(assumir).not.toBeDisabled());
    fireEvent.click(assumir);
    await waitFor(() => expect(mocks.assume).toHaveBeenCalledTimes(1));
    expect(mocks.assume.mock.calls[0]![0].data).toEqual({ conversationId: CONV_A, shopId: LOJA_A });
  });

  it("digitou e apagou depois de pedir a sugestão: ela não recria o texto", async () => {
    const pedido = adiado<{ ok: true; suggestion: string }>();
    mocks.suggest.mockReturnValue(pedido.promessa);
    montar();
    await abrir("Ana");
    fireEvent.click(screen.getByRole("button", { name: /sugerir resposta/i }));
    digitar("escrevi");
    digitar("");
    await act(async () => pedido.soltar({ ok: true, suggestion: "Olá, Ana!" }));
    expect(caixa().value).toBe("");
  });

  it("sugestão que chega depois da troca de loja não recria o rascunho apagado", async () => {
    const pedido = adiado<{ ok: true; suggestion: string }>();
    mocks.suggest.mockReturnValue(pedido.promessa);
    const r = montar();
    await abrir("Ana");
    fireEvent.click(screen.getByRole("button", { name: /sugerir resposta/i }));
    await waitFor(() => expect(mocks.suggest).toHaveBeenCalledTimes(1));
    mocks.shop = { id: LOJA_B };
    r.rerender(
      <QueryClientProvider client={qc}>
        <Pagina />
      </QueryClientProvider>,
    );
    await act(async () => pedido.soltar({ ok: true, suggestion: "Olá, Ana!" }));
    mocks.shop = { id: LOJA_A };
    r.rerender(
      <QueryClientProvider client={qc}>
        <Pagina />
      </QueryClientProvider>,
    );
    await abrir("Ana");
    expect(caixa().value).toBe("");
  });

  it("pediu sugestão, trocou de loja e VOLTOU antes da resposta: ela não entra", async () => {
    const pedido = adiado<{ ok: true; suggestion: string }>();
    mocks.suggest.mockReturnValue(pedido.promessa);
    const r = montar();
    await abrir("Ana");
    fireEvent.click(screen.getByRole("button", { name: /sugerir resposta/i }));
    await waitFor(() => expect(mocks.suggest).toHaveBeenCalledTimes(1));
    for (const loja of [LOJA_B, LOJA_A]) {
      mocks.shop = { id: loja };
      r.rerender(
        <QueryClientProvider client={qc}>
          <Pagina />
        </QueryClientProvider>,
      );
    }
    await abrir("Ana");
    await act(async () => pedido.soltar({ ok: true, suggestion: "Olá, Ana!" }));
    expect(caixa().value).toBe("");
    // descartada com aviso, não em silêncio
    expect(mocks.aviso).toHaveBeenCalledWith(expect.stringMatching(/loja foi trocada/i));
  });

  it("sugestão descartada porque o texto mudou: avisa, não some em silêncio", async () => {
    const pedido = adiado<{ ok: true; suggestion: string }>();
    mocks.suggest.mockReturnValue(pedido.promessa);
    montar();
    await abrir("Ana");
    fireEvent.click(screen.getByRole("button", { name: /sugerir resposta/i }));
    digitar("já escrevi");
    await act(async () => pedido.soltar({ ok: true, suggestion: "Olá, Ana!" }));
    expect(mocks.aviso).toHaveBeenCalledWith(expect.stringMatching(/sugestão descartada/i));
  });

  it("troca de loja zera os rascunhos", async () => {
    const r = montar();
    await abrir("Ana");
    digitar("oi Ana");
    // outra loja: a conversa sai e os rascunhos somem
    mocks.shop = { id: LOJA_B };
    r.rerender(
      <QueryClientProvider client={qc}>
        <Pagina />
      </QueryClientProvider>,
    );
    expect(screen.queryByPlaceholderText("Digite sua mensagem...")).toBeNull();
    // volta para a loja A: o rascunho antigo não volta
    mocks.shop = { id: LOJA_A };
    r.rerender(
      <QueryClientProvider client={qc}>
        <Pagina />
      </QueryClientProvider>,
    );
    await abrir("Ana");
    expect(caixa().value).toBe("");
  });
});

describe("Atendimento: Enviar só com a conversa liberada", () => {
  function janela(envioLiberado: boolean, onSend = vi.fn()) {
    render(
      <ChatWindow
        selectedConv={conversa(CONV_A, "Ana") as never}
        shopId={LOJA_A}
        currentUserId="user-1"
        messages={[]}
        draft="oi"
        setDraft={vi.fn()}
        onSend={onSend}
        onRetry={vi.fn()}
        sendPending={false}
        onAssume={vi.fn()}
        onRelease={vi.fn()}
        handoffPending={false}
        onSuggest={vi.fn()}
        suggestPending={false}
        scrollRef={{ current: null }}
        envioLiberado={envioLiberado}
        versaoDoRascunho={3}
        onLegendaEnviada={mocks.legendaEnviada}
      />,
    );
    return onSend;
  }

  it("não liberada: o botão trava e o Enter não envia", () => {
    const onSend = janela(false);
    expect(enviar()).toBeDisabled();
    // a mídia (com a legenda do rascunho) passa pela mesma trava
    expect(screen.getByRole("button", { name: "Anexar arquivo" })).toBeDisabled();
    fireEvent.keyDown(caixa(), { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
  });

  it("enquanto a mídia sobe (com a legenda do rascunho), Enviar e Enter travam", async () => {
    // o envio da mídia fica pendente: a tela está no meio do upload
    mocks.media.mockReturnValue(new Promise(() => {}));
    const onSend = janela(true);
    expect(enviar()).not.toBeDisabled();
    const arquivo = new File(["%PDF-1.4"], "contrato.pdf", { type: "application/pdf" });
    const seletor = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(seletor, { target: { files: [arquivo] } });
    await waitFor(() => expect(mocks.media).toHaveBeenCalledTimes(1));
    expect(enviar()).toBeDisabled();
    // nada muda a legenda durante o upload: nem a sugestão
    expect(screen.getByRole("button", { name: /sugerir resposta/i })).toBeDisabled();
    fireEvent.keyDown(caixa(), { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
  });

  it("mídia com legenda enviada: limpa pela versão capturada NO CLIQUE", async () => {
    mocks.media.mockResolvedValue({ ok: true });
    janela(true);
    const arquivo = new File(["%PDF-1.4"], "contrato.pdf", { type: "application/pdf" });
    const seletor = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(seletor, { target: { files: [arquivo] } });
    await waitFor(() => expect(mocks.legendaEnviada).toHaveBeenCalledTimes(1));
    // a legenda foi o texto da caixa no clique, e a limpeza leva a versão do clique
    expect(mocks.media.mock.calls[0]![0].data).toMatchObject({ caption: "oi" });
    expect(mocks.legendaEnviada).toHaveBeenCalledWith(3);
  });

  it("liberada: o botão destrava e o Enter envia", () => {
    const onSend = janela(true);
    expect(enviar()).not.toBeDisabled();
    fireEvent.keyDown(caixa(), { key: "Enter" });
    expect(onSend).toHaveBeenCalledTimes(1);
  });
});
