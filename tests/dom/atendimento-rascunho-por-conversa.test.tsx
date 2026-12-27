import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ComponentProps, type ComponentType } from "react";
import {
  avisoDaConversa,
  definirAvisoDeMidia,
  type AvisosDeMidia,
} from "@/components/admin/atendimento/avisos-de-midia";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import {
  AVISO_DE_ENVIO_INCERTO,
  AVISOS_DE_ENVIO,
  LINK_QUE_NAO_VALE,
} from "@/lib/atendimento/aviso-de-envio";
import { idDoReenvio } from "@/lib/atendimento/id-do-reenvio";
import { MIDIA_RECUSADA_PELA_FILA } from "@/lib/atendimento/whatsapp-media-fila-erros";

/*
 * Defeito achado pela auditoria da dona: ao trocar de conversa na mesma loja,
 * o rascunho acompanhava a troca, e Enviar mandava o texto do cliente A para o
 * cliente B. Respostas atrasadas (sugestão, envio) caíam na conversa aberta.
 * E a mídia: o pedido de mídia mora no banco (20261124002410); aqui o
 * "servidor" simulado guarda um pedido aberto por conversa, como o índice
 * UNIQUE do banco.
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

type PedidoNoBanco = {
  id: string;
  file_name: string;
  mime_type: string;
  media_type: string;
  sha256_original: string;
};

const mocks = vi.hoisted(() => ({
  shop: { id: "11111111-1111-4111-8111-111111111111", timezone: "America/Sao_Paulo" } as {
    id: string;
  } | null,
  convs: [] as Array<Record<string, unknown>>,
  mensagens: [] as Array<Record<string, unknown>>,
  // o pedido de mídia aberto de cada conversa, como o banco guarda
  abertos: {} as Record<string, PedidoNoBanco>,
  // o que já entrou na fila, por conversa (para a abertura atrasada)
  enfileirados: {} as Record<string, PedidoNoBanco[]>,
  seq: 0,
  send: vi.fn(),
  linkAbre: vi.fn(),
  suggest: vi.fn(),
  assume: vi.fn(),
  release: vi.fn(),
  abrirMidia: vi.fn(),
  media: vi.fn(),
  cancelar: vi.fn(),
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
vi.mock("@/lib/infra/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/atendimento/whatsapp-inbox.functions", () => ({
  sendWhatsAppReply: { __impl: (...a: unknown[]) => mocks.send(...a) },
  linkDaMensagemAbre: { __impl: (...a: unknown[]) => mocks.linkAbre(...a) },
  markConversationRead: { __impl: async () => ({ ok: true }) },
}));
vi.mock("@/lib/atendimento/contact-ai.functions", () => ({
  analyzeContactAI: { __impl: vi.fn() },
}));
vi.mock("@/lib/atendimento/conversation-handoff.functions", () => ({
  assumeConversation: { __impl: (...a: unknown[]) => mocks.assume(...a) },
  releaseConversation: { __impl: (...a: unknown[]) => mocks.release(...a) },
}));
vi.mock("@/lib/atendimento/conversation-copilot.functions", () => ({
  suggestConversationReply: { __impl: (...a: unknown[]) => mocks.suggest(...a) },
}));
vi.mock("@/lib/atendimento/audio-recebido.functions", () => ({ buscarAudioRecebido: vi.fn() }));
vi.mock("@/lib/atendimento/whatsapp-media.functions", () => ({
  MIDIA_SEM_POSSE: "Assuma a conversa para enviar arquivos.",
  MIDIA_FOTO_RECUSADA: "Não conseguimos usar esta foto.",
  MIDIA_VIDEO_RECUSADO: "Não conseguimos usar este arquivo.",
  MIDIA_CANCELADA: "Este envio foi descartado. Anexe o arquivo de novo para enviar.",
  MIDIA_PEDIDO_AUSENTE: "Este envio não existe mais. Anexe o arquivo de novo.",
  MIDIA_OUTRO_ARQUIVO:
    "Este não é o arquivo deste envio. Escolha o mesmo arquivo ou descarte o envio.",
  // impressão simulada: o mesmo conteúdo dá a mesma impressão
  impressaoSha256: async (bytes: Uint8Array) =>
    Array.from(bytes, (b) => b.toString(16).padStart(2, "0"))
      .join("")
      .padEnd(64, "0")
      .slice(0, 64),
  openWhatsAppMediaRequest: { __impl: (...a: unknown[]) => mocks.abrirMidia(...a) },
  sendWhatsAppMedia: { __impl: (...a: unknown[]) => mocks.media(...a) },
  cancelWhatsAppMediaRequest: { __impl: (...a: unknown[]) => mocks.cancelar(...a) },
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
    let conversa: string | null = null;
    const q = {
      select: () => q,
      eq: (c: string, v: string) => {
        if (c === "id") id = v;
        if (c === "shop_id") loja = v;
        if (c === "conversation_id") conversa = v;
        return q;
      },
      in: () => q,
      order: () => q,
      or: () => q,
      is: () => q,
      gte: () => q,
      limit: async () => ({
        data:
          tabela === "whatsapp_conversations"
            ? mocks.convs.filter((c) => c.shop_id === loja)
            : tabela === "whatsapp_messages"
              ? mocks.mensagens.filter((m) => m.conversation_id === conversa)
              : [],
        error: null,
      }),
      maybeSingle: async () => ({
        data:
          tabela === "whatsapp_media_pedidos"
            ? (mocks.abertos[conversa ?? ""] ?? null)
            : (mocks.convs.find((c) => c.id === id && c.shop_id === loja) ?? null),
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

/** o servidor simulado: abrir devolve o aberto da conversa ou cria um (UNIQUE) */
function abrirNoServidor(a: {
  data: {
    conversationId: string;
    fileName: string;
    mimeType: string;
    kind: string;
    sha256: string;
    deNovo?: boolean;
  };
}) {
  const naFila = (mocks.enfileirados[a.data.conversationId] ?? []).find(
    (p) => p.sha256_original === a.data.sha256,
  );
  const ja = mocks.abertos[a.data.conversationId] ?? (a.data.deNovo ? undefined : naFila);
  if (ja) {
    return {
      ok: true,
      pedidoId: ja.id,
      novo: false,
      estado: ja === naFila ? "enfileirado" : "aberto",
      fileName: ja.file_name,
      mimeType: ja.mime_type,
      kind: ja.media_type,
      sha256: ja.sha256_original,
    };
  }
  mocks.seq += 1;
  const novo = {
    id: `00000000-0000-4000-8000-${String(mocks.seq).padStart(12, "0")}`,
    file_name: a.data.fileName,
    mime_type: a.data.mimeType,
    media_type: a.data.kind,
    sha256_original: a.data.sha256,
  };
  mocks.abertos[a.data.conversationId] = novo;
  return {
    ok: true,
    pedidoId: novo.id,
    novo: true,
    estado: "aberto",
    fileName: novo.file_name,
    mimeType: novo.mime_type,
    kind: novo.media_type,
    sha256: novo.sha256_original,
  };
}
/** enviar ou descartar com sucesso: o pedido deixa de estar aberto */
function resolverNoServidor(conversationId: string) {
  delete mocks.abertos[conversationId];
}
/** enviar com sucesso: o pedido aberto passa para a fila */
function enfileirarNoServidor(conversationId: string) {
  const aberto = mocks.abertos[conversationId];
  if (aberto) (mocks.enfileirados[conversationId] ??= []).push(aberto);
  resolverNoServidor(conversationId);
}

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
const pdf = (nome = "contrato.pdf") => new File(["%PDF-1.4"], nome, { type: "application/pdf" });
function anexar(nome = "contrato.pdf") {
  const seletor = document.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(seletor, { target: { files: [pdf(nome)] } });
}
const pedidoDaChamada = (i: number) =>
  (mocks.media.mock.calls[i]![0] as { data: { pedidoId: string } }).data.pedidoId;
// o aviso da mídia é o elemento com role (status/alert): o texto com o nome
// fica dentro dele, num trecho próprio, então a busca é pelo aviso inteiro
// o texto que o leitor de tela lê: sem o trecho escondido (aria-hidden) do nome
const textoLido = (el: Element) => {
  const copia = el.cloneNode(true) as Element;
  copia.querySelectorAll('[aria-hidden="true"]').forEach((no) => no.remove());
  return copia.textContent ?? "";
};
const comTextoDoAviso = (re: RegExp) => (_conteudo: string, el: Element | null) =>
  (el?.getAttribute("role") === "status" || el?.getAttribute("role") === "alert") &&
  re.test(textoLido(el));

beforeEach(() => {
  mocks.shop = { id: LOJA_A };
  mocks.convs = [conversa(CONV_A, "Ana"), conversa(CONV_B, "Bruno")];
  mocks.mensagens = [];
  mocks.abertos = {};
  mocks.enfileirados = {};
  mocks.seq = 0;
  mocks.send.mockReset().mockResolvedValue({ ok: true });
  mocks.linkAbre.mockReset();
  mocks.suggest.mockReset();
  mocks.assume.mockReset();
  mocks.release.mockReset();
  mocks.abrirMidia.mockReset().mockImplementation(async (a) => abrirNoServidor(a));
  mocks.media.mockReset().mockImplementation(async (a: { data: { conversationId: string } }) => {
    enfileirarNoServidor(a.data.conversationId);
    return { ok: true, queued: true };
  });
  mocks.cancelar.mockReset().mockImplementation(async (a: { data: { conversationId: string } }) => {
    resolverNoServidor(a.data.conversationId);
    return { ok: true, estado: "cancelado" };
  });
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

  it("limite de sugestões: a tela diz quando volta, e escrever à mão e enviar continuam", async () => {
    const aviso =
      "Você pediu muitas sugestões seguidas. Volta em 4 minutos; até lá, escreva a resposta.";
    mocks.suggest.mockResolvedValue({ ok: false, error: "limite", aviso });
    montar();
    await abrir("Ana");
    digitar("Oi, Ana");
    fireEvent.click(screen.getByRole("button", { name: /sugerir resposta/i }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(aviso));
    expect(caixa().value).toBe("Oi, Ana");
    digitar("Oi, Ana, tudo bem?");
    await waitFor(() => expect(enviar()).not.toBeDisabled());
    fireEvent.click(enviar());
    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
    expect(mocks.send.mock.calls[0]![0].data).toMatchObject({ body: "Oi, Ana, tudo bem?" });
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
    expect(mocks.aviso).toHaveBeenCalledWith(expect.stringMatching(/estabelecimento foi trocado/i));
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

type Msg = { id: string; direction: "outbound"; body: null; status: string; created_at: string };
/** o que a tela entrega ao ChatWindow, sem o aviso (que mora na tela: ver ChatComAvisos) */
type PropsDaTela = Omit<ComponentProps<typeof ChatWindow>, "avisoJaEnviado" | "onAvisoDeMidia">;

/**
 * Faz o papel da tela de Atendimento para o ChatWindow sozinho: guarda o aviso
 * por conversa e remonta a tela por conversa (como o `key` da rota).
 */
function ChatComAvisos(p: PropsDaTela) {
  const [avisos, setAvisos] = useState<AvisosDeMidia>(() => new Map());
  const id = p.selectedConv.id;
  return (
    <ChatWindow
      key={id}
      {...p}
      avisoJaEnviado={avisoDaConversa(avisos, id)}
      onAvisoDeMidia={(aviso) => setAvisos((m) => definirAvisoDeMidia(m, id, aviso))}
    />
  );
}

function props(extra: Partial<PropsDaTela> = {}): PropsDaTela {
  return {
    selectedConv: conversa(CONV_A, "Ana") as never,
    shopId: LOJA_A,
    fuso: "America/Sao_Paulo",
    currentUserId: "user-1",
    messages: [],
    draft: "",
    setDraft: vi.fn(),
    onSend: vi.fn(),
    onRetry: vi.fn(),
    sendPending: false,
    onAssume: vi.fn(),
    onRelease: vi.fn(),
    handoffPending: false,
    onSuggest: vi.fn(),
    suggestPending: false,
    scrollRef: { current: null },
    envioLiberado: true,
    versaoDoRascunho: 1,
    onLegendaEnviada: mocks.legendaEnviada,
    ...extra,
  };
}

describe("Atendimento: Enviar só com a conversa liberada", () => {
  function janela(envioLiberado: boolean, onSend = vi.fn()) {
    render(
      <ChatComAvisos {...props({ envioLiberado, onSend, draft: "oi", versaoDoRascunho: 3 })} />,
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
    anexar();
    await waitFor(() => expect(mocks.media).toHaveBeenCalledTimes(1));
    expect(enviar()).toBeDisabled();
    // nada muda a legenda durante o upload: nem a sugestão
    expect(screen.getByRole("button", { name: /sugerir resposta/i })).toBeDisabled();
    fireEvent.keyDown(caixa(), { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
  });

  it("mídia com legenda enviada: limpa pela versão capturada NO CLIQUE", async () => {
    janela(true);
    anexar();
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

describe("Atendimento: mensagem que não saiu", () => {
  const FALHOU = "0b8a6f7e-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
  const enviada = (extra: Record<string, unknown> = {}) =>
    ({
      id: FALHOU,
      direction: "outbound",
      body: "Olá!",
      status: "failed",
      created_at: "2026-12-09T10:00:00Z",
      error: "not_connected",
      media_type: null,
      sent_by: "user-1",
      ...extra,
    }) as PropsDaTela["messages"][number];
  const janela = (messages: PropsDaTela["messages"], onRetry = vi.fn()) => {
    render(<ChatComAvisos {...props({ messages, onRetry })} />);
    return onRetry;
  };

  it("linha antiga com o código cru: a tela mostra a frase, e o botão manda a mensagem", () => {
    const onRetry = janela([enviada()]);
    expect(screen.getByText(AVISOS_DE_ENVIO.desconectado)).toBeInTheDocument();
    expect(screen.queryByText(/whatsapp_/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(onRetry).toHaveBeenCalledWith({ id: FALHOU, body: "Olá!" });
  });

  it.each([null, "send_error"])("falha que não prova que não saiu (%s): sem botão", (error) => {
    janela([enviada({ error })]);
    expect(screen.getByText(AVISO_DE_ENVIO_INCERTO)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).toBeNull();
  });

  it("já reenviada: o botão some", () => {
    janela([enviada(), enviada({ id: idDoReenvio(FALHOU), status: "queued", error: null })]);
    expect(screen.getByText("Reenviada mais abaixo.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).toBeNull();
  });

  it("dois toques, antes de a conversa atualizar, pedem o mesmo id ao servidor", async () => {
    mocks.mensagens = [{ ...enviada(), conversation_id: CONV_A, shop_id: LOJA_A }];
    montar();
    await abrir("Ana");
    const tocar = async (vezes: number) => {
      const botao = await screen.findByRole("button", { name: "Tentar novamente" });
      await waitFor(() => expect(botao).not.toBeDisabled());
      fireEvent.click(botao);
      await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(vezes));
    };
    await tocar(1);
    await tocar(2);
    const pedidos = mocks.send.mock.calls.map((c) => (c[0] as { data: unknown }).data);
    const pedido = {
      conversationId: CONV_A,
      shopId: LOJA_A,
      body: "Olá!",
      clientRequestId: idDoReenvio(FALHOU),
      reenvioDe: FALHOU,
    };
    expect(pedidos).toEqual([pedido, pedido]);
  });

  describe("com o link do horário (o código fica escondido)", () => {
    const comLink = { body: "Confirme: https://brizu.test/horario#t=…" };
    const abrirConversa = async () => {
      mocks.mensagens = [{ ...enviada(comLink), conversation_id: CONV_A, shop_id: LOJA_A }];
      montar();
      await abrir("Ana");
    };

    it("o link não abre mais: a frase no lugar do botão", async () => {
      mocks.linkAbre.mockResolvedValue({ abre: false });
      await abrirConversa();
      expect(await screen.findByText(LINK_QUE_NAO_VALE)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Tentar novamente" })).toBeNull();
      expect(mocks.linkAbre).toHaveBeenCalledWith({
        data: { conversationId: CONV_A, shopId: LOJA_A, messageId: FALHOU },
      });
    });

    it("deixou de valer entre a pergunta e o toque: o botão dá lugar à frase", async () => {
      mocks.linkAbre.mockResolvedValueOnce({ abre: true }).mockResolvedValue({ abre: false });
      mocks.send.mockRejectedValue(new Error(LINK_QUE_NAO_VALE));
      await abrirConversa();
      const botao = await screen.findByRole("button", { name: "Tentar novamente" });
      await waitFor(() => expect(botao).not.toBeDisabled());
      fireEvent.click(botao);
      expect(await screen.findByText(LINK_QUE_NAO_VALE)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Tentar novamente" })).toBeNull();
    });
  });

  it.each([null, "image"])("pode ter saído (mídia: %s): pede para conferir, sem botão", (midia) => {
    const error = "delivery_confirmation_pending:whatsapp_evolution_delivery_uncertain";
    janela([enviada({ status: "queued", error, media_type: midia })]);
    expect(screen.getByText(AVISO_DE_ENVIO_INCERTO)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).toBeNull();
  });
});

describe("Atendimento: hora da mensagem", () => {
  it("é a do relógio da loja, não a do aparelho", () => {
    const mensagem = {
      id: "m-1",
      direction: "inbound" as const,
      body: "Oi",
      status: "received",
      created_at: "2026-12-01T13:05:00Z",
      error: null,
      media_type: null,
      sent_by: null,
    };
    render(<ChatComAvisos {...props({ messages: [mensagem], fuso: "America/Manaus" })} />);
    expect(screen.getByText("09:05")).toBeInTheDocument();
  });
});

describe("Atendimento: nome longo e recusas da fila de mídia", () => {
  it("nome de 190 caracteres: o trecho visível vem encurtado com a extensão; o nome inteiro fica no title e para o leitor de tela", async () => {
    const longo = `relatorio-anual-${"x".repeat(170)}.pdf`;
    mocks.media.mockReturnValue(new Promise(() => {}));
    render(<ChatComAvisos {...props()} />);
    anexar(longo);
    const nome = await screen.findByTitle(longo);
    // o nome inteiro está no texto para o leitor de tela (sr-only)
    expect(screen.getByText(longo, { selector: ".sr-only" })).toBeInTheDocument();
    // o trecho visível é cortado no meio, com a extensão, e fica fora da leitura
    const visivel = nome.querySelector('[aria-hidden="true"]');
    expect(visivel?.textContent).toMatch(/^relatorio-anual-x+…x+\.pdf$/);
    expect(visivel!.textContent!.length).toBeLessThanOrEqual(48);
    // o envio chega ao servidor antes de o teste terminar (nada vaza para o próximo)
    await waitFor(() => expect(mocks.media).toHaveBeenCalledTimes(1));
  });

  it("nome com mais de 200 caracteres: avisa antes de abrir o pedido, sem a mensagem crua do servidor", async () => {
    mocks.abrirMidia.mockClear();
    mocks.media.mockClear();
    render(<ChatComAvisos {...props()} />);
    anexar(`${"x".repeat(200)}.pdf`);
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringContaining("O nome do arquivo tem mais de 200 caracteres"),
      ),
    );
    expect(mocks.abrirMidia).not.toHaveBeenCalled();
    expect(mocks.media).not.toHaveBeenCalled();
  });

  it("nome com exatamente 200 caracteres segue para o pedido (o limite é o do servidor)", async () => {
    mocks.abrirMidia.mockClear();
    render(<ChatComAvisos {...props()} />);
    anexar(`${"x".repeat(196)}.pdf`);
    await waitFor(() => expect(mocks.abrirMidia).toHaveBeenCalledTimes(1));
    expect(mocks.abrirMidia.mock.calls[0]![0].data).toMatchObject({
      fileName: `${"x".repeat(196)}.pdf`,
    });
  });

  it("recusa definitiva da fila (22023/23505): mensagem clara, sem Repetir e sem 'tente de novo'", async () => {
    mocks.media.mockImplementationOnce(async (a: { data: { conversationId: string } }) => {
      // o servidor cancela o pedido ao recusar: nada fica aberto no banco
      delete mocks.abertos[a.data.conversationId];
      throw new Error(MIDIA_RECUSADA_PELA_FILA);
    });
    render(<ChatComAvisos {...props()} />);
    anexar();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(MIDIA_RECUSADA_PELA_FILA));
    expect(String(vi.mocked(toast.error).mock.calls.at(-1)![0])).not.toMatch(/tente de novo/);
    // o pedido recusado sai da tela (depois da leitura do banco): sem Repetir, sem aviso
    await waitFor(() => expect(screen.queryByRole("button", { name: "Repetir envio" })).toBeNull());
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(screen.getByRole("button", { name: "Anexar arquivo" })).not.toBeDisabled();
  });

  it("erro temporário da fila continua com 'tente de novo' e Repetir envio", async () => {
    mocks.media.mockRejectedValueOnce(
      new Error("Não foi possível enviar o arquivo agora. Tente de novo."),
    );
    render(<ChatComAvisos {...props()} />);
    anexar();
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringContaining('Use "Repetir envio" para tentar de novo sem duplicar.'),
      ),
    );
    expect(await screen.findByRole("button", { name: "Repetir envio" })).toBeInTheDocument();
  });
});

describe("Atendimento: a chave do pedido de mídia nasce no banco", () => {
  it("abre o pedido no servidor antes de subir, e o envio leva a chave do banco", async () => {
    render(<ChatComAvisos {...props()} />);
    anexar();
    await waitFor(() => expect(mocks.media).toHaveBeenCalledTimes(1));
    expect(mocks.abrirMidia.mock.calls[0]![0].data).toMatchObject({
      conversationId: CONV_A,
      shopId: LOJA_A,
      fileName: "contrato.pdf",
      mimeType: "application/pdf",
      kind: "document",
    });
    expect(pedidoDaChamada(0)).toBe("00000000-0000-4000-8000-000000000001");
  });

  it("resposta perdida: Repetir manda o MESMO pedido (o conteúdo ficou na tela)", async () => {
    mocks.media
      .mockRejectedValueOnce(new Error("Não foi possível enviar o arquivo agora. Tente de novo."))
      .mockImplementationOnce(async (a: { data: { conversationId: string } }) => {
        resolverNoServidor(a.data.conversationId);
        return { ok: true };
      });
    render(<ChatComAvisos {...props()} />);
    anexar();
    // o aviso com Repetir já aparece no preparo: espera o envio falhar
    await waitFor(() => expect(mocks.media).toHaveBeenCalledTimes(1));
    expect(
      await screen.findByText(comTextoDoAviso(/Não confirmamos o envio de “contrato.pdf”/)),
    ).toBeInTheDocument();
    const repetir = await screen.findByRole("button", { name: "Repetir envio" });
    await waitFor(() => expect(repetir).not.toBeDisabled());
    fireEvent.click(repetir);
    await waitFor(() => expect(mocks.media).toHaveBeenCalledTimes(2));
    expect(pedidoDaChamada(1)).toBe(pedidoDaChamada(0));
    // um só pedido aberto em todo o caminho
    expect(mocks.abrirMidia).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Repetir envio" })).toBeNull());
  });

  it("segundo arquivo enquanto o primeiro prepara: aviso claro, Repetir e Descartar à vista", async () => {
    mocks.media.mockReturnValue(new Promise(() => {}));
    render(<ChatComAvisos {...props()} />);
    anexar("contrato.pdf");
    await waitFor(() => expect(mocks.media).toHaveBeenCalledTimes(1));
    expect(screen.getByText(comTextoDoAviso(/Enviando “contrato.pdf”/))).toBeInTheDocument();
    // os dois botões continuam na tela (Repetir desabilitado enquanto envia)
    expect(screen.getByRole("button", { name: "Repetir envio" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Descartar" })).not.toBeDisabled();
    anexar("outro.pdf");
    await new Promise((r) => setTimeout(r, 30));
    expect(mocks.abrirMidia).toHaveBeenCalledTimes(1);
    expect(mocks.media).toHaveBeenCalledTimes(1);
  });

  it("pedido aberto em outra aba: o servidor devolve o mesmo, nada sobe com chave nova", async () => {
    render(<ChatComAvisos {...props()} />);
    // a outra aba abriu um pedido depois que esta tela montou
    await act(async () => {
      mocks.abertos[CONV_A] = {
        id: "99999999-9999-4999-8999-999999999999",
        file_name: "foto.webp",
        mime_type: "image/webp",
        media_type: "image",
        sha256_original: "f".repeat(64),
      };
    });
    anexar("contrato.pdf");
    // o aviso aparece com o pedido do servidor, e não houve upload
    expect(
      await screen.findByText(
        comTextoDoAviso(/Há um envio em preparo nesta conversa: “foto.webp”/),
      ),
    ).toBeInTheDocument();
    expect(mocks.media).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Repetir envio" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Descartar" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Anexar arquivo" })).toBeDisabled();
  });

  it("recusa por falta de posse: nada a repetir, o aviso some", async () => {
    mocks.media.mockImplementationOnce(async (a: { data: { conversationId: string } }) => {
      resolverNoServidor(a.data.conversationId);
      throw new Error("Assuma a conversa para enviar arquivos.");
    });
    render(<ChatComAvisos {...props()} />);
    anexar();
    await waitFor(() => expect(mocks.media).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByRole("button", { name: "Repetir envio" })).toBeNull();
  });

  it("a mensagem do pedido aparece na conversa: o aviso some (o banco confirma)", async () => {
    mocks.media.mockRejectedValueOnce(new Error("Falha de rede"));
    const r = render(<ChatComAvisos {...props()} />);
    anexar();
    // o aviso com Repetir já aparece no preparo: espera o envio falhar
    await waitFor(() => expect(mocks.media).toHaveBeenCalledTimes(1));
    await screen.findByText(comTextoDoAviso(/Não confirmamos o envio/));
    await screen.findByRole("button", { name: "Repetir envio" });
    const id = pedidoDaChamada(0);
    // o worker/a fila já tinha gravado: o pedido não está mais aberto no banco
    resolverNoServidor(CONV_A);
    const mensagem: Msg = {
      id,
      direction: "outbound",
      body: null,
      status: "queued",
      created_at: "2026-12-10T10:00:00Z",
    };
    r.rerender(<ChatComAvisos {...props({ messages: [mensagem] as never })} />);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Repetir envio" })).toBeNull());
  });

  it("Descartar resolve no servidor (cancelado) e libera outro anexo, com outra chave", async () => {
    mocks.media.mockRejectedValueOnce(new Error("Falha de rede"));
    render(<ChatComAvisos {...props()} />);
    anexar();
    // o aviso com Descartar já aparece no preparo: espera o envio falhar
    await waitFor(() => expect(mocks.media).toHaveBeenCalledTimes(1));
    await screen.findByText(comTextoDoAviso(/Não confirmamos o envio/));
    const descartar = await screen.findByRole("button", { name: "Descartar" });
    await waitFor(() => expect(descartar).not.toBeDisabled());
    fireEvent.click(descartar);
    await waitFor(() => expect(mocks.cancelar).toHaveBeenCalledTimes(1));
    expect(mocks.cancelar.mock.calls[0]![0].data).toEqual({
      conversationId: CONV_A,
      shopId: LOJA_A,
      pedidoId: pedidoDaChamada(0),
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Anexar arquivo" })).not.toBeDisabled(),
    );
    anexar("outro.pdf");
    await waitFor(() => expect(mocks.media).toHaveBeenCalledTimes(2));
    expect(pedidoDaChamada(1)).not.toBe(pedidoDaChamada(0));
  });

  it("Descartar sem resposta do servidor: o pedido continua (nada liberado)", async () => {
    mocks.media.mockRejectedValueOnce(new Error("Falha de rede"));
    mocks.cancelar.mockRejectedValue(new Error("Falha de rede"));
    render(<ChatComAvisos {...props()} />);
    anexar();
    // o aviso com Descartar já aparece no preparo: espera o envio falhar
    await waitFor(() => expect(mocks.media).toHaveBeenCalledTimes(1));
    await screen.findByText(comTextoDoAviso(/Não confirmamos o envio/));
    const descartar = await screen.findByRole("button", { name: "Descartar" });
    await waitFor(() => expect(descartar).not.toBeDisabled());
    fireEvent.click(descartar);
    await waitFor(() => expect(mocks.cancelar).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Descartar" })).not.toBeDisabled(),
    );
    expect(screen.getByRole("button", { name: "Repetir envio" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Anexar arquivo" })).toBeDisabled();
  });

  it("envio pendurado: Descartar resolve e a conversa destrava", async () => {
    mocks.media.mockReturnValue(new Promise(() => {}));
    render(<ChatComAvisos {...props()} />);
    anexar();
    // o envio já saiu e ficou pendurado
    await waitFor(() => expect(mocks.media).toHaveBeenCalledTimes(1));
    const descartar = await screen.findByRole("button", { name: "Descartar" });
    expect(descartar).not.toBeDisabled();
    fireEvent.click(descartar);
    await waitFor(() => expect(mocks.cancelar).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Descartar" })).toBeNull());
  });

  it("a conversa mudou durante o preparo: recusa sem travar (Descartar à vista)", async () => {
    // libera no clique, recusa logo antes do envio
    const conferir = vi.fn().mockReturnValueOnce(null).mockReturnValue("A conversa mudou.");
    render(<ChatComAvisos {...props({ conferirConversa: conferir })} />);
    anexar();
    await waitFor(() => expect(conferir).toHaveBeenCalledTimes(2));
    expect(mocks.media).not.toHaveBeenCalled();
    expect(await screen.findByRole("button", { name: "Descartar" })).not.toBeDisabled();
  });

  /** a outra tela já enfileirou o arquivo; a tela atrasada abre o MESMO arquivo */
  async function telaAtrasadaComOMesmoArquivo() {
    render(<ChatComAvisos {...props()} />);
    anexar();
    await waitFor(() => expect(mocks.media).toHaveBeenCalledTimes(1));
    cleanup();
    render(<ChatComAvisos {...props()} />);
    anexar();
    return await screen.findByText(comTextoDoAviso(/Este arquivo já foi enviado nesta conversa/));
  }
  const avisoJaEnviado = () =>
    screen.getByText(
      comTextoDoAviso(/Este arquivo já foi enviado nesta conversa \(“contrato.pdf”\)/),
    );

  it("abertura atrasada do MESMO arquivo que outra tela já pôs na fila: não sai de novo sem pedir", async () => {
    await telaAtrasadaComOMesmoArquivo();
    expect(avisoJaEnviado()).toBeInTheDocument();
    expect(avisoJaEnviado().closest('[role="alert"]')).not.toBeNull();
    await new Promise((r) => setTimeout(r, 30));
    expect(mocks.media).toHaveBeenCalledTimes(1);
    // mandar de novo é uma ação explícita da pessoa
    fireEvent.click(screen.getByRole("button", { name: "Enviar de novo" }));
    await waitFor(() => expect(mocks.media).toHaveBeenCalledTimes(2));
    expect(mocks.abrirMidia.mock.calls[2]![0].data).toMatchObject({ deNovo: true });
    expect(pedidoDaChamada(1)).not.toBe(pedidoDaChamada(0));
    await waitFor(() => expect(screen.queryByText(/já foi enviado nesta conversa/)).toBeNull());
  });

  it("o aviso 'já foi enviado' não some sozinho (10 s depois continua) e o teclado chega no Enviar de novo", async () => {
    // relógio falso ANTES de montar: um setTimeout de auto-dispensa criado pelo
    // aviso cairia nele e o avanço de 10 s o dispararia (shouldAdvanceTime deixa
    // as promessas e os waitFor andarem normalmente)
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await telaAtrasadaComOMesmoArquivo();
      expect(avisoJaEnviado()).toBeInTheDocument();
      // os efeitos do aviso rodam antes do avanço: um temporizador que ele
      // agende já está no relógio falso quando os 10 s passam
      await act(async () => {});
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      expect(avisoJaEnviado()).toBeInTheDocument();
      expect(mocks.media).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
    // pelo teclado: Tab chega no botão e Enter envia
    const usuario = userEvent.setup();
    const botao = screen.getByRole("button", { name: "Enviar de novo" });
    for (let i = 0; i < 40 && document.activeElement !== botao; i++) await usuario.tab();
    expect(document.activeElement).toBe(botao);
    await usuario.keyboard("{Enter}");
    await waitFor(() => expect(mocks.media).toHaveBeenCalledTimes(2));
  });

  it("o aviso é da conversa em que apareceu: outra conversa não o herda nem o envia", async () => {
    const r = render(<ChatComAvisos {...props()} />);
    anexar();
    await waitFor(() => expect(mocks.media).toHaveBeenCalledTimes(1));
    anexar();
    await screen.findByText(comTextoDoAviso(/Este arquivo já foi enviado nesta conversa/));
    // a mesma tela passa a mostrar a conversa B (sem remontar)
    r.rerender(<ChatComAvisos {...props({ selectedConv: conversa(CONV_B, "Bruno") as never })} />);
    expect(screen.queryByText(/já foi enviado nesta conversa/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Enviar de novo" })).toBeNull();
    expect(mocks.media).toHaveBeenCalledTimes(1);
  });

  it("um arquivo recusado (formato) não apaga o aviso", async () => {
    await telaAtrasadaComOMesmoArquivo();
    const seletor = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(seletor, {
      target: { files: [new File(["texto"], "nota.txt", { type: "text/plain" })] },
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(avisoJaEnviado()).toBeInTheDocument();
  });

  it("Fechar aviso tira o aviso e não envia nada", async () => {
    await telaAtrasadaComOMesmoArquivo();
    fireEvent.click(screen.getByRole("button", { name: "Fechar aviso" }));
    expect(screen.queryByText(/já foi enviado nesta conversa/)).toBeNull();
    await new Promise((r) => setTimeout(r, 30));
    expect(mocks.media).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Anexar arquivo" })).not.toBeDisabled();
  });
});

describe("Atendimento: o pedido de mídia vem do banco em qualquer tela", () => {
  it("recarregar no meio do envio: a tela nova lê o MESMO pedido; Repetir pede o arquivo e usa a chave", async () => {
    mocks.media.mockReturnValueOnce(new Promise(() => {}));
    const primeira = montar();
    await abrir("Ana");
    anexar();
    await waitFor(() => expect(mocks.media).toHaveBeenCalledTimes(1));
    const chave = pedidoDaChamada(0);
    // recarrega: a chamada morre com a página antiga; o banco guarda o pedido
    primeira.unmount();
    montar();
    await abrir("Ana");
    expect(
      await screen.findByText(
        comTextoDoAviso(/Há um envio em preparo nesta conversa: “contrato.pdf”/),
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Anexar arquivo" })).toBeDisabled();
    // Repetir sem o conteúdo: escolhe o mesmo arquivo de novo, com a chave do banco
    const seletor = document.querySelector('input[type="file"]') as HTMLInputElement;
    const clique = vi.spyOn(seletor, "click").mockImplementation(() => {});
    fireEvent.click(screen.getByRole("button", { name: "Repetir envio" }));
    expect(clique).toHaveBeenCalled();
    fireEvent.change(seletor, { target: { files: [pdf()] } });
    await waitFor(() => expect(mocks.media).toHaveBeenCalledTimes(2));
    expect(pedidoDaChamada(1)).toBe(chave);
    expect(mocks.abrirMidia).toHaveBeenCalledTimes(1);
  });

  it("depois de recarregar, Repetir com OUTRO arquivo é recusado (só o mesmo arquivo)", async () => {
    mocks.media.mockReturnValueOnce(new Promise(() => {}));
    const primeira = montar();
    await abrir("Ana");
    anexar();
    await waitFor(() => expect(mocks.media).toHaveBeenCalledTimes(1));
    primeira.unmount();
    montar();
    await abrir("Ana");
    await screen.findByText(
      comTextoDoAviso(/Há um envio em preparo nesta conversa: “contrato.pdf”/),
    );
    const seletor = document.querySelector('input[type="file"]') as HTMLInputElement;
    vi.spyOn(seletor, "click").mockImplementation(() => {});
    fireEvent.click(screen.getByRole("button", { name: "Repetir envio" }));
    const outro = new File(["%PDF-1.7 outro conteúdo"], "contrato.pdf", {
      type: "application/pdf",
    });
    fireEvent.change(seletor, { target: { files: [outro] } });
    await new Promise((r) => setTimeout(r, 30));
    // nada subiu com o arquivo errado, e o pedido continua à vista
    expect(mocks.media).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Descartar" })).toBeInTheDocument();
  });

  it("preparo atrasado: o pedido é aberto no clique; a tela nova vê esse pedido e nada abre outro", async () => {
    const { prepareBrowserImage } = await import("@/lib/media/browser-image-upload");
    const preparo = adiado<{ file: File }>();
    vi.mocked(prepareBrowserImage).mockReturnValueOnce(preparo.promessa as never);
    const primeira = montar();
    await abrir("Ana");
    const foto = new File(["imagem"], "foto.png", { type: "image/png" });
    fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, {
      target: { files: [foto] },
    });
    // o pedido já está aberto no banco, com o preparo ainda em curso
    await waitFor(() => expect(mocks.abrirMidia).toHaveBeenCalledTimes(1));
    expect(mocks.media).not.toHaveBeenCalled();
    // sai e volta: a tela nova mostra o pedido e não deixa anexar outro
    primeira.unmount();
    montar();
    await abrir("Ana");
    expect(
      await screen.findByText(comTextoDoAviso(/Há um envio em preparo nesta conversa: “foto.png”/)),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Anexar arquivo" })).toBeDisabled();
    // o preparo antigo termina: sobe com a chave do MESMO pedido
    await act(async () =>
      preparo.soltar({ file: new File(["webp"], "foto.webp", { type: "image/webp" }) }),
    );
    await waitFor(() => expect(mocks.media).toHaveBeenCalledTimes(1));
    expect(mocks.abrirMidia).toHaveBeenCalledTimes(1);
    expect(mocks.media.mock.calls[0]![0].data).toMatchObject({
      pedidoId: "00000000-0000-4000-8000-000000000001",
      fileName: "foto.webp",
      mimeType: "image/webp",
    });
  });

  it("troca de conversa com o envio em curso: B não herda o aviso; ao voltar, A mostra o pedido", async () => {
    mocks.media.mockReturnValueOnce(new Promise(() => {}));
    montar();
    await abrir("Ana");
    anexar();
    await waitFor(() => expect(mocks.media).toHaveBeenCalledTimes(1));
    await abrir("Bruno", { esperarCaixa: false });
    await waitFor(() => expect(caixa()).not.toBeDisabled());
    expect(screen.queryByRole("button", { name: "Descartar" })).toBeNull();
    await abrir("Ana", { esperarCaixa: false });
    expect(
      await screen.findByText(
        comTextoDoAviso(/Há um envio em preparo nesta conversa: “contrato.pdf”/),
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Anexar arquivo" })).toBeDisabled();
  });
});

describe("Atendimento: o aviso 'já foi enviado' sobrevive a sair da conversa e voltar", () => {
  it("o arquivo que já foi para a fila em A: o aviso fica quando se troca para B e se volta para A", async () => {
    const primeira = montar();
    await abrir("Ana");
    anexar();
    await waitFor(() => expect(mocks.media).toHaveBeenCalledTimes(1));
    // a mesma pessoa abre a tela de novo (outra aba) e anexa o mesmo arquivo
    primeira.unmount();
    montar();
    await abrir("Ana");
    anexar();
    expect(
      await screen.findByText(
        comTextoDoAviso(/Este arquivo já foi enviado nesta conversa \(“contrato.pdf”\)/),
      ),
    ).toBeInTheDocument();
    // sai para B: o aviso de A não aparece lá
    await abrir("Bruno");
    expect(screen.queryByText(/já foi enviado nesta conversa/)).toBeNull();
    // volta para A: o aviso continua, com a ação de mandar de novo
    await abrir("Ana");
    expect(
      await screen.findByText(
        comTextoDoAviso(/Este arquivo já foi enviado nesta conversa \(“contrato.pdf”\)/),
      ),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Enviar de novo" }));
    await waitFor(() => expect(mocks.media).toHaveBeenCalledTimes(2));
  });
});
