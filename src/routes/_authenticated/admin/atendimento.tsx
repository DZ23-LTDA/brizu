import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Inbox } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useActiveShop } from "@/hooks/use-active-shop";
import {
  markConversationRead,
  sendWhatsAppReply,
} from "@/lib/atendimento/whatsapp-inbox.functions";
import { analyzeContactAI } from "@/lib/atendimento/contact-ai.functions";
import {
  assumeConversation,
  releaseConversation,
} from "@/lib/atendimento/conversation-handoff.functions";
import { motivoRecusaConversa } from "@/components/admin/atendimento/motivo-handoff";
import { idDoReenvio } from "@/lib/atendimento/id-do-reenvio";
import { suggestConversationReply } from "@/lib/atendimento/conversation-copilot.functions";
import { buscaDoAtendimento } from "@/lib/comum/buscas-das-rotas";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

// Subcomponentes refatorados
import { ConversationList } from "@/components/admin/atendimento/ConversationList";
import { ChatWindow } from "@/components/admin/atendimento/ChatWindow";
import {
  avisoDaConversa,
  definirAvisoDeMidia,
  tocarAvisoDeMidia,
  type AvisosDeMidia,
} from "@/components/admin/atendimento/avisos-de-midia";
import { Customer360 } from "@/components/admin/atendimento/Customer360";
import type { Conv } from "@/components/admin/atendimento/types";
import { BarraConversaNoCelular } from "@/components/admin/atendimento/barra-conversa-celular";
import {
  aplicarSugestao,
  chaveDoRascunho,
  definirRascunho,
  limparSeNaoMudou,
  textoDoRascunho,
  versaoDoRascunho,
  type Rascunhos,
} from "@/components/admin/atendimento/rascunhos";
import {
  colunasNoCelular,
  type PainelNoCelular,
} from "@/components/admin/atendimento/colunas-no-celular";
import { useFilaDeConversas } from "@/hooks/use-fila-de-conversas";
import { useMensagensDaConversa } from "@/hooks/use-mensagens-da-conversa";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { relogioDaLoja } from "@/lib/shop-clock";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

export const Route = createFileRoute("/_authenticated/admin/atendimento")({
  validateSearch: buscaDoAtendimento,
  head: () => ({ meta: [{ title: "Central de Atendimento — Brizu" }] }),
  pendingComponent: () => (
    <div className="p-8 space-y-4">
      <div className="h-8 w-64 bg-muted animate-pulse rounded" />
      <div className="grid grid-cols-1 md:grid-cols-[300px_1fr] gap-4 h-[600px]">
        <div className="bg-muted animate-pulse rounded" />
        <div className="bg-muted animate-pulse rounded" />
      </div>
    </div>
  ),
  component: AtendimentoPage,
});

function AtendimentoPage() {
  const doRamo = useTextoDoRamo();
  const searchParams = Route.useSearch();
  const { user } = useAuth();
  const { shop } = useActiveShop({ kind: "admin" });
  const qc = useQueryClient();
  const send = useServerFn(sendWhatsAppReply);
  const markRead = useServerFn(markConversationRead);
  const analyze = useServerFn(analyzeContactAI);

  const assume = useServerFn(assumeConversation);
  const release = useServerFn(releaseConversation);
  const suggestFn = useServerFn(suggestConversationReply);

  const navigate = Route.useNavigate();
  const [selectedId, setSelectedId] = useState<string | null>(searchParams.conversation ?? null);
  const [painelNoCelular, setPainelNoCelular] = useState<PainelNoCelular>("conversa");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<{
    kind: "all" | "unassigned" | "mine" | "dept";
    deptId?: string;
  }>({ kind: searchParams.aba === "fila" ? "unassigned" : "all" });
  // o aviso do sino também é clicado com a tela já aberta
  useEffect(() => {
    if (searchParams.aba === "fila") setFilter({ kind: "unassigned" });
  }, [searchParams.aba]);
  // Um rascunho por conversa (ver rascunhos.ts): trocar de conversa mostra o
  // rascunho DAQUELA conversa, e nada do que se digitou para A vai para B.
  const [rascunhos, setRascunhos] = useState<Rascunhos>({});
  // Aviso "este arquivo já foi enviado" por conversa: fica aqui (e não no
  // compositor, que é remontado a cada conversa) para sobreviver a trocar de
  // conversa e voltar.
  const [avisosDeMidia, setAvisosDeMidia] = useState<AvisosDeMidia>(() => new Map());
  // abrir uma conversa com aviso a põe entre as mais recentes (não é despejada
  // por ter recebido aviso há muito tempo, se a pessoa está vendo a conversa)
  useEffect(() => {
    if (selectedId !== null) setAvisosDeMidia((m) => tocarAvisoDeMidia(m, selectedId));
  }, [selectedId]);
  // o mapa em vigor, lido por respostas atrasadas fora do render
  const rascunhosRef = useRef<Rascunhos>(rascunhos);
  rascunhosRef.current = rascunhos;
  // trocou de loja: a conversa selecionada e os rascunhos são da anterior (a
  // resposta iria para o cliente da outra loja)
  // Guarda a última loja REAL: de "sem loja" (contextos carregando) para a A não
  // zera nada (a conversa do link continua); de uma loja para OUTRA, zera.
  const [lojaDaConversa, setLojaDaConversa] = useState<string | null>(shop?.id ?? null);
  // Geração da loja: sobe a cada troca. Resposta atrasada (sugestão) pedida
  // numa geração anterior não entra, mesmo voltando para a mesma loja antes
  // de ela chegar (o mapa zerado faria a versão do rascunho voltar a 0).
  const [geracaoDaLoja, setGeracaoDaLoja] = useState(0);
  const geracaoRef = useRef(0);
  geracaoRef.current = geracaoDaLoja;
  if (shop?.id && shop.id !== lojaDaConversa) {
    if (lojaDaConversa !== null) {
      setSelectedId(null);
      setRascunhos({});
      setAvisosDeMidia(new Map());
      setGeracaoDaLoja((g) => g + 1);
    }
    setLojaDaConversa(shop.id);
  }
  const chaveAberta = shop?.id && selectedId ? chaveDoRascunho(shop.id, selectedId) : null;
  const draft = textoDoRascunho(rascunhos, chaveAberta);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (searchParams.conversation) {
      setSelectedId(searchParams.conversation);
      setPainelNoCelular("conversa");
    }
  }, [searchParams.conversation]);

  const fila = useFilaDeConversas({
    shopId: shop?.id,
    pessoa: user?.id,
    aba: filter.kind,
    busca: search,
  });

  const conversa = useMensagensDaConversa(shop?.id, selectedId);

  // A conversa selecionada é DESTA loja? Conferido no banco pela própria conversa
  // (id + shop_id), não pela fila carregada (filtrada e limitada): vale para link
  // direto (?conversation=) e para conversa fora da janela da fila.
  const conversaDaLoja = useQuery({
    queryKey: ["atend-conv-da-loja", shop?.id, selectedId],
    enabled: !!shop?.id && !!selectedId,
    // mesma cadência da fila: a conversa fora dela também mostra assumir/devolver
    refetchInterval: 8000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("whatsapp_conversations")
        .select("*")
        .eq("id", selectedId!)
        .eq("shop_id", shop!.id)
        .maybeSingle();
      if (error) throw error;
      return (data as Conv | null) ?? null;
    },
  });
  // A fila já vem filtrada pela loja em vigor (chave com shop.id): estar nela
  // confirma a conversa sem esperar a conferência individual.
  const naFilaDaLoja = !!selectedId && fila.conversas.some((c) => c.id === selectedId);
  const conversaConfirmada = naFilaDaLoja || !!conversaDaLoja.data;
  // sem resposta definitiva do banco (carregando, ou a conferência falhou) não é
  // "conversa de outra loja": é "não deu para conferir ainda"
  const conferindoConversa =
    !conversaConfirmada && (conversaDaLoja.isFetching || conversaDaLoja.data === undefined);

  // Realtime
  useEffect(() => {
    if (!shop?.id) return;
    const channel = supabase.channel(`atend-${shop.id}`);
    for (const event of ["INSERT", "UPDATE"] as const) {
      channel.on(
        "postgres_changes",
        {
          event,
          schema: "public",
          table: "whatsapp_messages",
          filter: `shop_id=eq.${shop.id}`,
        },
        () => {
          qc.invalidateQueries({ queryKey: ["atend-convs", shop.id] });
          qc.invalidateQueries({ queryKey: ["atend-msgs", shop.id, selectedId] });
        },
      );
    }
    channel.subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [shop?.id, selectedId, qc]);

  // Só marca como lida a conversa conferida como desta loja, e manda a última mensagem
  // que está na tela: se outra chegou depois dela, o servidor não zera, a lista é
  // recarregada e o efeito roda de novo com a mensagem nova.
  const ultimaExibida = conversa.mensagens?.at(-1)?.id;
  useEffect(() => {
    if (!shop?.id || !selectedId || !conversaConfirmada || !ultimaExibida) return;
    const shopId = shop.id;
    markRead({ data: { conversationId: selectedId, shopId, lastMessageId: ultimaExibida } })
      .then((r) =>
        qc.invalidateQueries({
          queryKey: r.lida ? ["atend-convs", shopId] : ["atend-msgs", shopId, selectedId],
        }),
      )
      .catch(() => toast.error("Não foi possível marcar a conversa como lida."));
  }, [
    shop?.id,
    selectedId,
    conversaConfirmada,
    ultimaExibida,
    conversa.mensagens?.length,
    markRead,
    qc,
  ]);

  /**
   * null se a conversa foi selecionada na loja em vigor E é dela (conferido no
   * banco); senão, a recusa. Não depende da fila carregada.
   */
  const RECUSA_CONVERSA = conferindoConversa
    ? conversaDaLoja.isError
      ? "Não foi possível conferir esta conversa agora. Tente de novo em instantes."
      : "Ainda conferindo esta conversa. Tente de novo em instantes."
    : "Essa conversa não é do estabelecimento atual. Selecione de novo.";
  // Conferência viva (lida no momento do uso, não no render que começou a ação):
  // o envio de mídia passa por awaits antes de chamar o servidor.
  const conversaLiberadaRef = useRef<string | null>(null);
  conversaLiberadaRef.current =
    !!shop && !!selectedId && lojaDaConversa === shop.id && conversaConfirmada ? selectedId : null;

  /**
   * Toda ação leva a conversa e a loja CAPTURADAS no clique (nunca lidas depois,
   * quando a tela já pode estar em outra conversa). Recusa se, no clique, a
   * conversa capturada não for a liberada desta loja.
   */
  type Alvo = { conversationId: string; shopId: string };
  function alvoDoClique(): Alvo | null {
    return shop?.id && selectedId ? { conversationId: selectedId, shopId: shop.id } : null;
  }
  function exigirConversaDaLoja(alvo: Alvo): Promise<never> | null {
    return conversaLiberadaRef.current !== null &&
      conversaLiberadaRef.current === alvo.conversationId &&
      shop?.id === alvo.shopId
      ? null
      : Promise.reject(new Error(RECUSA_CONVERSA));
  }
  /** Roda a ação com o alvo do clique; sem conversa e loja, avisa e não faz nada. */
  function comAlvo(acao: (alvo: Alvo) => void) {
    const alvo = alvoDoClique();
    if (alvo) acao(alvo);
    else toast.error(RECUSA_CONVERSA);
  }

  const sendMut = useMutation({
    mutationFn: (
      input: Alvo & {
        body: string;
        clientRequestId: string;
        reenvioDe?: string;
        versaoDoClique?: number;
      },
    ) =>
      exigirConversaDaLoja(input) ??
      send({
        data: {
          conversationId: input.conversationId,
          shopId: input.shopId,
          body: input.body,
          clientRequestId: input.clientRequestId,
          reenvioDe: input.reenvioDe,
        },
      }),
    onSuccess: (_r, input) => {
      // apaga só o rascunho da conversa ENVIADA, e só se ele não mudou desde o
      // clique (o reenvio de uma mensagem antiga não mexe no rascunho)
      if (input.versaoDoClique !== undefined) {
        const chave = chaveDoRascunho(input.shopId, input.conversationId);
        const versao = input.versaoDoClique;
        setRascunhos((r) => limparSeNaoMudou(r, chave, versao));
      }
      toast.success("Mensagem adicionada à fila de envio.");
      qc.invalidateQueries({ queryKey: ["atend-msgs", input.shopId, input.conversationId] });
      qc.invalidateQueries({ queryKey: ["atend-convs", input.shopId] });
    },
    onError: (error: Error, input) => {
      toast.error(mensagemDeErroParaTela(error, "Falha ao enfileirar mensagem."));
      // reenviada por outra pessoa: a conversa mostra a mensagem dela
      qc.invalidateQueries({ queryKey: ["atend-msgs", input.shopId, input.conversationId] });
      // o link deixou de valer entre a pergunta e o toque: o botão dá lugar à frase
      qc.invalidateQueries({ queryKey: ["atend-link", input.shopId] });
    },
  });

  const assumeMut = useMutation({
    mutationFn: (alvo: Alvo) => exigirConversaDaLoja(alvo) ?? assume({ data: alvo }),
    onSuccess: (_r, alvo) => {
      toast.success("Conversa assumida por você.");
      qc.invalidateQueries({ queryKey: ["atend-convs", alvo.shopId] });
    },
    onError: (error: Error, alvo) => {
      const r = motivoRecusaConversa(error, "Não foi possível assumir agora. Tente de novo.");
      toast.error(r.mensagem);
      if (r.atualizarFila) qc.invalidateQueries({ queryKey: ["atend-convs", alvo.shopId] });
    },
  });

  const releaseMut = useMutation({
    mutationFn: (alvo: Alvo) => exigirConversaDaLoja(alvo) ?? release({ data: alvo }),
    onSuccess: (_r, alvo) => {
      toast.success("Conversa devolvida para a Sofia.");
      qc.invalidateQueries({ queryKey: ["atend-convs", alvo.shopId] });
    },
    onError: (error: Error, alvo) => {
      const r = motivoRecusaConversa(error, "Não foi possível devolver agora. Tente de novo.");
      toast.error(r.mensagem);
      if (r.atualizarFila) qc.invalidateQueries({ queryKey: ["atend-convs", alvo.shopId] });
    },
  });

  const suggestMut = useMutation({
    mutationFn: (input: Alvo & { versaoAntes: number; geracao: number }) =>
      exigirConversaDaLoja(input) ??
      suggestFn({ data: { conversationId: input.conversationId, shopId: input.shopId } }),
    // a sugestão entra só na conversa PEDIDA, sem sobrescrever o que foi digitado
    onSuccess: (r, input) => {
      if (!r.ok) {
        toast.error(r.aviso ?? "Não foi possível sugerir resposta.");
        return;
      }
      // pedida antes de uma troca de loja: descartada, com aviso
      if (geracaoRef.current !== input.geracao) {
        toast.message("Sugestão descartada: o estabelecimento foi trocado depois do pedido.");
        return;
      }
      const chave = chaveDoRascunho(input.shopId, input.conversationId);
      // o texto mudou depois do pedido (pela versão): avisa em vez de sumir
      if (versaoDoRascunho(rascunhosRef.current, chave) !== input.versaoAntes) {
        toast.message("Sugestão descartada: o texto foi editado depois do pedido.");
        return;
      }
      setRascunhos((atual) => aplicarSugestao(atual, chave, r.suggestion, input.versaoAntes));
    },
    onError: (error: Error) =>
      toast.error(mensagemDeErroParaTela(error, "Não foi possível sugerir resposta.")),
  });

  const analyzeMut = useMutation({
    mutationFn: (alvo: Alvo) =>
      exigirConversaDaLoja(alvo) ??
      analyze({
        data: { conversation_id: alvo.conversationId, shop_id: alvo.shopId, force: true },
      }),
    onSuccess: (r, alvo) => {
      if (!r.ok) {
        toast.error(
          r.aviso ??
            (r.skipped === "no_messages"
              ? "Esta conversa ainda não tem mensagens para analisar."
              : r.skipped === "pedida_ha_pouco"
                ? "A análise foi pedida há pouco. Espere dois minutos para pedir de novo."
                : "Não foi possível atualizar a análise agora. Tente de novo em dois minutos."),
        );
        return;
      }
      qc.invalidateQueries({ queryKey: ["atend-convs", alvo.shopId] });
      qc.invalidateQueries({ queryKey: ["atend-conv-da-loja", alvo.shopId, alvo.conversationId] });
    },
    onError: (error: Error) =>
      toast.error(
        mensagemDeErroParaTela(error, "Não foi possível atualizar a análise agora. Tente de novo."),
      ),
  });

  // a da fila (atualizada a cada 8 s) ou, fora dela (link direto, além dos 200 ou
  // de outro status), a própria conversa conferida no banco como desta loja
  // sem selectedId não há conversa: "Voltar" nunca recai num dado antigo
  const selected = selectedId
    ? (fila.conversas.find((c) => c.id === selectedId) ?? conversaDaLoja.data ?? null)
    : null;

  // F11 (ver colunasNoCelular): no celular, uma coluna por vez e caminho de volta.
  function abrirConversa(id: string) {
    setSelectedId(id);
    setPainelNoCelular("conversa");
  }
  function voltarParaLista() {
    setSelectedId(null);
    setPainelNoCelular("conversa");
    // o ?conversation do link reabriria a conversa num recarregamento
    if (searchParams.conversation)
      void navigate({ search: (prev) => ({ ...prev, conversation: undefined }), replace: true });
  }
  const colunas = colunasNoCelular(!!selected, painelNoCelular, !!shop?.id);

  return (
    <div className="h-[calc(100vh-120px)] flex flex-col space-y-4 p-4 md:p-6 animate-in fade-in slide-in-from-bottom-4">
      <div className="flex items-center justify-between shrink-0">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-foreground flex items-center gap-2">
            Central de Atendimento{" "}
            <Badge variant="outline" className="text-xs text-gold-ink border-gold/30">
              Sofia v2
            </Badge>
          </h1>
          <p className="text-muted-foreground mt-1">
            Inbox unificado com Inteligência Artificial e Copiloto.
          </p>
        </div>
      </div>

      {selected && (
        <BarraConversaNoCelular
          nome={selected.contact_name || selected.phone}
          painel={painelNoCelular}
          podeVerFicha={!!shop?.id}
          onVoltar={voltarParaLista}
          onTrocarPainel={setPainelNoCelular}
        />
      )}

      {/* três colunas só a partir de lg: no tablet o menu lateral já ocupa 256 px e cada
          coluna ficava com pouco mais de 100 px */}
      <div className="grid grid-cols-1 lg:grid-cols-4 gap-4 flex-1 min-h-0">
        <Card
          className={cn(
            "lg:col-span-1 overflow-hidden border-gold/10 flex flex-col shadow-lg bg-card/50 backdrop-blur-sm",
            colunas.lista,
          )}
        >
          <ConversationList
            conversations={fila.conversas}
            selectedId={selectedId}
            onSelect={abrirConversa}
            search={search}
            onSearchChange={setSearch}
            filter={filter}
            onFilterChange={(f) => {
              setFilter(f);
              // sem isto, voltar ao aviso do sino não reabriria a fila
              if (searchParams.aba)
                void navigate({ search: (prev) => ({ ...prev, aba: undefined }), replace: true });
            }}
            counts={fila.contagem}
            temMais={fila.mais}
            carregando={fila.carregando}
            erro={fila.erro}
            tentando={fila.tentando}
            onTentar={fila.tentar}
            carregandoMais={fila.carregandoMais}
            onCarregarMais={fila.carregarMais}
            fuso={relogioDaLoja(shop)}
          />
        </Card>

        <Card
          className={cn(
            "lg:col-span-2 overflow-hidden border-gold/10 flex flex-col shadow-lg bg-card/50 backdrop-blur-sm",
            !selected && "items-center justify-center text-muted-foreground p-12 text-center",
            colunas.conversa,
          )}
        >
          {selected ? (
            <ChatWindow
              key={`${shop?.id ?? ""}:${selected.id}`}
              selectedConv={selected}
              avisoJaEnviado={avisoDaConversa(avisosDeMidia, selected.id)}
              onAvisoDeMidia={(aviso) =>
                setAvisosDeMidia((m) => definirAvisoDeMidia(m, selected.id, aviso))
              }
              shopId={shop?.id ?? ""}
              fuso={relogioDaLoja(shop)}
              conferirConversa={(id) =>
                conversaLiberadaRef.current === id ? null : RECUSA_CONVERSA
              }
              currentUserId={user?.id ?? null}
              messages={conversa.mensagens ?? []}
              anteriores={conversa}
              draft={draft}
              setDraft={(texto) => {
                // o ChatWindow é montado por conversa: esta chave é a dele
                if (chaveAberta) setRascunhos((r) => definirRascunho(r, chaveAberta, texto));
              }}
              versaoDoRascunho={versaoDoRascunho(rascunhos, chaveAberta)}
              onLegendaEnviada={(versaoDoClique) => {
                if (chaveAberta)
                  setRascunhos((r) => limparSeNaoMudou(r, chaveAberta, versaoDoClique));
              }}
              envioLiberado={conversaLiberadaRef.current === selected.id}
              onSend={() =>
                comAlvo((alvo) =>
                  sendMut.mutate({
                    ...alvo,
                    body: draft.trim(),
                    versaoDoClique: versaoDoRascunho(rascunhos, chaveAberta),
                    clientRequestId: crypto.randomUUID(),
                  }),
                )
              }
              onRetry={({ id, body }) =>
                // reenvio de uma mensagem antiga: não mexe no rascunho da caixa
                comAlvo((alvo) =>
                  sendMut.mutate({
                    ...alvo,
                    body,
                    clientRequestId: idDoReenvio(id),
                    reenvioDe: id,
                  }),
                )
              }
              sendPending={sendMut.isPending}
              onAssume={() => comAlvo((alvo) => assumeMut.mutate(alvo))}
              onRelease={() => comAlvo((alvo) => releaseMut.mutate(alvo))}
              handoffPending={assumeMut.isPending || releaseMut.isPending}
              onSuggest={() =>
                comAlvo((alvo) =>
                  suggestMut.mutate({
                    ...alvo,
                    versaoAntes: versaoDoRascunho(rascunhos, chaveAberta),
                    geracao: geracaoDaLoja,
                  }),
                )
              }
              suggestPending={suggestMut.isPending}
              scrollRef={scrollRef}
            />
          ) : (
            <div className="space-y-4">
              <div className="h-20 w-20 rounded-full bg-gold/10 flex items-center justify-center mx-auto text-gold-ink">
                <Inbox className="h-10 w-10" />
              </div>
              <h3 className="text-xl font-semibold">Nenhuma conversa selecionada</h3>
              <p className="max-w-xs mx-auto">
                {doRamo(
                  "Selecione um cliente na lista ao lado para iniciar o atendimento ou auditar a Sofia.",
                )}
              </p>
            </div>
          )}
        </Card>

        {selected && shop?.id && (
          <Card
            className={cn(
              "lg:col-span-1 overflow-hidden border-gold/10 shadow-lg bg-card/50 backdrop-blur-sm",
              colunas.ficha,
            )}
          >
            <Customer360
              conv={selected}
              shopId={shop.id}
              onAnalyze={() => comAlvo((alvo) => analyzeMut.mutate(alvo))}
              analyzing={analyzeMut.isPending}
            />
          </Card>
        )}
      </div>
    </div>
  );
}
