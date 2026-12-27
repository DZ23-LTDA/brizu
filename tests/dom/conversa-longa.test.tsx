// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { createRef, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Conversa com mais de 500 mensagens: a tela lia as 500 mais ANTIGAS, e as novas não apareciam.
 * O banco falso aplica ordem, limite e cursor como o PostgREST, sobre 1.203 mensagens com empates
 * de horário (o desempate é pelo id).
 */
type Linha = { id: string; created_at: string };
const banco = vi.hoisted(() => ({
  linhas: [] as Array<{ id: string; created_at: string }>,
  falhar: false,
  leituras: 0,
  segurar: null as null | Promise<void>,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => {
      const ordens: Array<{ col: "id" | "created_at"; asc: boolean }> = [];
      let cursor: { em: string; id: string } | null = null;
      const q = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => ({ data: null, error: null }),
        order: (col: "id" | "created_at", o: { ascending: boolean }) => {
          ordens.push({ col, asc: o.ascending });
          return q;
        },
        or: (filtro: string) => {
          const m =
            /^created_at\.lt\."([^"]+)",and\(created_at\.eq\."([^"]+)",id\.lt\.([\w-]+)\)$/.exec(
              filtro,
            );
          if (!m || m[1] !== m[2]) throw new Error(`filtro inesperado: ${filtro}`);
          cursor = { em: m[1]!, id: m[3]! };
          return q;
        },
        // só a consulta das apagadas para todos usa `not`
        not: async () => ({
          data: banco.linhas.filter((l) => (l as { apagada_em?: string }).apagada_em),
          error: null,
        }),
        limit: async (n: number) => {
          banco.leituras += 1;
          await banco.segurar;
          if (banco.falhar) return { data: null, error: { message: "fora do ar" } };
          const c = cursor;
          const data = banco.linhas
            .filter((l) => !c || l.created_at < c.em || (l.created_at === c.em && l.id < c.id))
            .sort((a, b) => {
              for (const { col, asc } of ordens)
                if (a[col] !== b[col]) return a[col] < b[col] === asc ? -1 : 1;
              return 0;
            })
            .slice(0, n);
          return { data, error: null };
        },
      };
      return q;
    },
  },
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => vi.fn() }));
vi.mock("@/lib/atendimento/whatsapp-inbox.functions", () => ({ linkDaMensagemAbre: vi.fn() }));
vi.mock("@/lib/atendimento/midia-recebida.functions", () => ({ buscarMidiaRecebida: vi.fn() }));
vi.mock("@/lib/atendimento/whatsapp-media.functions", () => ({
  cancelWhatsAppMediaRequest: vi.fn(),
  openWhatsAppMediaRequest: vi.fn(),
  sendWhatsAppMedia: vi.fn(),
  impressaoSha256: vi.fn(),
  MIDIA_CANCELADA: "a",
  MIDIA_OUTRO_ARQUIVO: "b",
  MIDIA_PEDIDO_AUSENTE: "c",
  MIDIA_SEM_POSSE: "d",
}));

import { ChatWindow } from "@/components/admin/atendimento/ChatWindow";
import type { Conv, Message } from "@/components/admin/atendimento/types";
import { useMensagensDaConversa } from "@/hooks/use-mensagens-da-conversa";

// três mensagens por segundo: muitos empates, inclusive na emenda das páginas
const linha = (n: number): Linha => ({
  id: `m-${String(n).padStart(5, "0")}`,
  created_at: new Date(Date.UTC(2031, 0, 1) + Math.floor(n / 3) * 1000).toISOString(),
});
const ids = (de: number, ate: number) =>
  Array.from({ length: ate - de }, (_, i) => linha(de + i).id);

function montarHook() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  const atualizar = () =>
    act(() => qc.refetchQueries({ queryKey: ["atend-msgs", "loja-a", "conv-1"] }));
  const h = renderHook(({ conversa }) => useMensagensDaConversa("loja-a", conversa), {
    wrapper,
    initialProps: { conversa: "conv-1" },
  });
  return { ...h, atualizar, qc };
}

beforeEach(() => {
  banco.linhas = Array.from({ length: 1203 }, (_, i) => linha(i));
  banco.falhar = false;
  banco.leituras = 0;
  banco.segurar = null;
});
afterEach(cleanup);

describe("conversa com mais de 500 mensagens", () => {
  it("mostra as 500 mais novas, na ordem de leitura, e carrega o resto sem repetir nem pular", async () => {
    const { result } = montarHook();
    const lidas = () => result.current.mensagens?.map((m) => m.id);
    await waitFor(() => expect(lidas()).toEqual(ids(703, 1203)));
    expect(result.current.haAnteriores).toBe(true);

    act(() => result.current.carregarAnteriores());
    await waitFor(() => expect(lidas()).toEqual(ids(203, 1203)));
    act(() => result.current.carregarAnteriores());
    await waitFor(() => expect(lidas()).toEqual(ids(0, 1203)));
    expect(result.current.haAnteriores).toBe(false);
  });

  it("mensagem nova com anteriores abertas: entra no fim, nada some, e a atualização é uma leitura só", async () => {
    const { result, atualizar } = montarHook();
    await waitFor(() => expect(result.current.haAnteriores).toBe(true));
    act(() => result.current.carregarAnteriores());
    await waitFor(() => expect(result.current.mensagens).toHaveLength(1000));

    banco.linhas.push(linha(1203), linha(1204));
    banco.leituras = 0;
    await atualizar();
    expect(banco.leituras).toBe(1);
    await waitFor(() => expect(result.current.mensagens?.map((m) => m.id)).toEqual(ids(203, 1205)));
    expect(result.current.haAnteriores).toBe(true);
  });

  it("chegaram mais de 500 de uma vez: recomeça das novas, sem buraco no meio", async () => {
    const { result, atualizar } = montarHook();
    await waitFor(() => expect(result.current.mensagens).toHaveLength(500));
    for (let n = 1203; n < 1903; n += 1) banco.linhas.push(linha(n));
    await atualizar();
    await waitFor(() =>
      expect(result.current.mensagens?.map((m) => m.id)).toEqual(ids(1403, 1903)),
    );
    expect(result.current.haAnteriores).toBe(true);
  });

  it("a janela recomeçou enquanto as anteriores carregavam: não emenda com buraco", async () => {
    const { result, atualizar } = montarHook();
    await waitFor(() => expect(result.current.mensagens).toHaveLength(500));
    let soltar = () => {};
    banco.segurar = new Promise<void>((ok) => (soltar = ok));
    act(() => result.current.carregarAnteriores());
    await waitFor(() => expect(result.current.carregandoAnteriores).toBe(true));
    banco.segurar = null;
    for (let n = 1203; n < 1903; n += 1) banco.linhas.push(linha(n));
    await atualizar();
    soltar();
    await waitFor(() => expect(result.current.carregandoAnteriores).toBe(false));
    await waitFor(() =>
      expect(result.current.mensagens?.map((m) => m.id)).toEqual(ids(1403, 1903)),
    );
  });

  it("trocar de conversa enquanto carrega: o botão da outra não aparece carregando", async () => {
    const { result, rerender } = montarHook();
    await waitFor(() => expect(result.current.mensagens).toHaveLength(500));
    banco.segurar = new Promise<void>(() => {});
    act(() => result.current.carregarAnteriores());
    await waitFor(() => expect(result.current.carregandoAnteriores).toBe(true));
    banco.segurar = null;
    rerender({ conversa: "conv-2" });
    expect(result.current.carregandoAnteriores).toBe(false);
  });

  it("apagada para todos entre as anteriores, já na tela: o texto sai na atualização", async () => {
    Object.assign(banco.linhas[300]!, { body: "SEGREDO" });
    const { result, atualizar } = montarHook();
    await waitFor(() => expect(result.current.haAnteriores).toBe(true));
    act(() => result.current.carregarAnteriores());
    await waitFor(() => expect(result.current.mensagens).toHaveLength(1000));

    banco.linhas[300] = { ...banco.linhas[300]!, apagada_em: "2031-02-01T00:00:00Z" } as Linha;
    await atualizar();
    await waitFor(() => {
      const m = result.current.mensagens?.find((x) => x.id === linha(300).id);
      expect(m).toMatchObject({ body: null, apagada_em: "2031-02-01T00:00:00Z" });
    });
  });

  it("fechar a conversa descarta a cópia em memória: ao reabrir, nada antigo aparece", async () => {
    const { result, rerender, qc } = montarHook();
    await waitFor(() => expect(result.current.mensagens).toHaveLength(500));
    rerender({ conversa: "conv-2" });
    await waitFor(() =>
      expect(qc.getQueryData(["atend-msgs", "loja-a", "conv-1"])).toBeUndefined(),
    );
  });

  it("exatamente 500: não oferece anteriores que não existem", async () => {
    banco.linhas = banco.linhas.slice(0, 500);
    const { result } = montarHook();
    await waitFor(() => expect(result.current.mensagens).toHaveLength(500));
    expect(result.current.haAnteriores).toBe(false);
  });

  it("falhou ao carregar anteriores: diz, mantém o que já estava e deixa tentar de novo", async () => {
    const { result } = montarHook();
    await waitFor(() => expect(result.current.haAnteriores).toBe(true));
    banco.falhar = true;
    act(() => result.current.carregarAnteriores());
    await waitFor(() => expect(result.current.falhouAnteriores).toBe(true));
    expect(result.current.mensagens).toHaveLength(500);
    expect(result.current.haAnteriores).toBe(true);
  });
});

describe("a janela da conversa com anteriores", () => {
  const conv = { id: "conv-1", pipeline_status: "bot_active", phone: "61999990000" } as Conv;
  const msg = (n: number) =>
    ({ ...linha(n), direction: "inbound", body: `texto ${n}`, status: "received" }) as Message;
  const scrollRef = createRef<HTMLDivElement>();
  const carregar = vi.fn();
  const janela = (messages: Message[], estado: Partial<Record<string, boolean>> = {}) => (
    <ChatWindow
      selectedConv={conv}
      shopId="loja-a"
      fuso="America/Sao_Paulo"
      currentUserId="user-1"
      messages={messages}
      anteriores={{
        haAnteriores: true,
        carregandoAnteriores: false,
        falhouAnteriores: false,
        ...estado,
        carregarAnteriores: carregar,
      }}
      draft=""
      setDraft={() => {}}
      onSend={() => {}}
      onRetry={() => {}}
      sendPending={false}
      onAssume={() => {}}
      onRelease={() => {}}
      handoffPending={false}
      onSuggest={() => {}}
      suggestPending={false}
      scrollRef={scrollRef}
      envioLiberado
      versaoDoRascunho={0}
      onLegendaEnviada={() => {}}
      avisoJaEnviado={null}
      onAvisoDeMidia={() => {}}
    />
  );

  it("mensagem apagada para todos diz isso no lugar do texto e do arquivo", () => {
    render(
      janela([
        { ...msg(1), body: null, media_type: null, apagada_em: "2031-01-01T00:00:00.000Z" },
        {
          ...msg(2),
          direction: "outbound",
          body: null,
          status: "failed",
          apagada_em: "2031-01-01T00:00:00.000Z",
        },
      ]),
    );
    expect(screen.getAllByText("Mensagem apagada")).toHaveLength(2);
    expect(screen.queryByText("texto 1")).toBeNull();
    expect(screen.queryByRole("button", { name: /tentar novamente/i })).toBeNull();
  });

  it("o áudio recebido e o enviado se ouvem na conversa; falta de transcrição, só no recebido", () => {
    const audio = { ...msg(1), media_type: "audio", body: "[áudio]" } as Message;
    const { rerender } = render(janela([audio]));
    expect(screen.getByRole("button", { name: "Ouvir áudio" })).toBeTruthy();
    expect(screen.getByText(/Sem transcrição/)).toBeTruthy();
    rerender(janela([{ ...audio, body: "🎙️ quero um corte" }]));
    expect(screen.queryByText(/Sem transcrição/)).toBeNull();
    rerender(janela([{ ...audio, direction: "outbound" }]));
    expect(screen.getByRole("button", { name: "Ouvir áudio" })).toBeTruthy();
    expect(screen.queryByText(/Sem transcrição/)).toBeNull();
  });

  it("o botão carrega, trava enquanto carrega, avisa a falha e some no começo da conversa", () => {
    const { rerender } = render(janela([msg(5)]));
    screen.getByRole("button", { name: "Carregar mensagens anteriores" }).click();
    expect(carregar).toHaveBeenCalledTimes(1);
    rerender(janela([msg(5)], { carregandoAnteriores: true }));
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Carregando…" }).disabled).toBe(
      true,
    );
    rerender(janela([msg(5)], { falhouAnteriores: true }));
    expect(screen.getByRole("alert").textContent).toContain("mensagens anteriores");
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeTruthy();
    rerender(janela([msg(5)], { haAnteriores: false }));
    expect(screen.queryByRole("button", { name: /anteriores/ })).toBeNull();
  });

  // o jsdom não mede: 100 px por mensagem, janela de 150 px
  function medida(quantas: number) {
    const el = scrollRef.current!;
    Object.defineProperty(el, "clientHeight", { configurable: true, get: () => 150 });
    Object.defineProperty(el, "scrollHeight", {
      configurable: true,
      get: () => el.querySelectorAll("[data-mensagem]").length * 100,
    });
    expect(el.scrollHeight).toBe(quantas * 100);
    return el;
  }
  const novas = () => screen.queryByRole("button", { name: "Mensagem nova: ir para o fim" });

  it("anteriores entram por cima e a leitura fica na mesma mensagem", () => {
    const { rerender } = render(janela([5, 6, 7, 8].map(msg)));
    const el = medida(4);
    rerender(janela([5, 6, 7, 8].map(msg)));
    el.scrollTop = 10;
    rerender(janela([3, 4, 5, 6, 7, 8].map(msg)));
    expect(el.scrollTop).toBe(210);
    expect(novas()).toBeNull();
  });

  it("mensagem nova: quem está no fim vai junto; quem lê acima fica, e o botão leva até ela", () => {
    const { rerender } = render(janela([5, 6, 7, 8].map(msg)));
    const el = medida(4);
    rerender(janela([5, 6, 7, 8].map(msg)));
    el.scrollTop = 250;
    rerender(janela([5, 6, 7, 8, 9].map(msg)));
    expect(el.scrollTop).toBe(500);
    expect(novas()).toBeNull();

    el.scrollTop = 10;
    rerender(janela([5, 6, 7, 8, 9, 10].map(msg)));
    expect(el.scrollTop).toBe(10);
    fireEvent.click(novas()!);
    expect(el.scrollTop).toBe(600);
    expect(novas()).toBeNull();
  });

  it("quem envia vai para o fim ver a própria mensagem", () => {
    const { rerender } = render(janela([5, 6, 7, 8].map(msg)));
    const el = medida(4);
    rerender(janela([5, 6, 7, 8].map(msg)));
    el.scrollTop = 10;
    const minha = { ...msg(9), direction: "outbound", sent_by: "user-1" } as Message;
    rerender(janela([...[5, 6, 7, 8].map(msg), minha]));
    expect(el.scrollTop).toBe(500);
  });
});
