import { logger } from "@/lib/logger";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  Inbox,
  Loader2,
  Flame,
  AlertTriangle,
  Clock,
  Bot,
  UserCircle2,
  AlertCircle,
} from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useActiveShop } from "@/hooks/use-active-shop";
import { sendWhatsAppReply, markConversationRead } from "@/lib/whatsapp-inbox.functions";
import { analyzeContactAI } from "@/lib/contact-ai.functions";
import { assumeConversation, releaseConversation } from "@/lib/conversation-handoff.functions";
import { motivoRecusaConversa } from "@/components/admin/atendimento/motivo-handoff";
import { suggestConversationReply } from "@/lib/conversation-copilot.functions";
import { z } from "zod";
import { Card } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

// Subcomponentes refatorados
import { ConversationList } from "@/components/admin/atendimento/ConversationList";
import { ChatWindow } from "@/components/admin/atendimento/ChatWindow";
import { Customer360 } from "@/components/admin/atendimento/Customer360";
import type { Conv, Message } from "@/components/admin/atendimento/types";
import { BarraConversaNoCelular } from "@/components/admin/atendimento/barra-conversa-celular";
import {
  colunasNoCelular,
  type PainelNoCelular,
} from "@/components/admin/atendimento/colunas-no-celular";

export const Route = createFileRoute("/_authenticated/admin/atendimento")({
  validateSearch: z.object({ conversation: z.string().uuid().optional() }),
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
  const searchParams = Route.useSearch();
  const { user } = useAuth();
  const { shop } = useActiveShop({ kind: "admin" });
  const qc = useQueryClient();
  const send = useServerFn(sendWhatsAppReply);
  const markRead = useServerFn(markConversationRead);
  const analyze = useServerFn(analyzeContactAI);
  const analyzeMut = useMutation({
    mutationFn: (cid: string) =>
      shop?.id
        ? analyze({ data: { conversation_id: cid, shop_id: shop.id, force: true } })
        : Promise.reject(new Error("A loja ainda não carregou. Tente de novo.")),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["atend-convs"] }),
  });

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
  }>({ kind: "all" });
  const [draft, setDraft] = useState("");
  // trocou de loja: a conversa selecionada e o rascunho são da anterior (a
  // resposta iria para o cliente da outra loja)
  // Guarda a última loja REAL: de "sem loja" (contextos carregando) para a A não
  // zera nada (a conversa do link continua); de uma loja para OUTRA, zera.
  const [lojaDaConversa, setLojaDaConversa] = useState<string | null>(shop?.id ?? null);
  if (shop?.id && shop.id !== lojaDaConversa) {
    if (lojaDaConversa !== null) {
      setSelectedId(null);
      setDraft("");
    }
    setLojaDaConversa(shop.id);
  }
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (searchParams.conversation) {
      setSelectedId(searchParams.conversation);
      setPainelNoCelular("conversa");
    }
  }, [searchParams.conversation]);

  const convs = useQuery({
    queryKey: ["atend-convs", shop?.id],
    enabled: !!shop?.id,
    refetchInterval: 8000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("whatsapp_conversations")
        .select("*")
        .eq("shop_id", shop!.id)
        .in("status", ["open", "pending"])
        .order("last_message_at", { ascending: false })
        .limit(200);
      if (error) throw error;
      return data as Conv[];
    },
  });

  const messages = useQuery({
    queryKey: ["atend-msgs", shop?.id, selectedId],
    enabled: !!shop?.id && !!selectedId,
    refetchInterval: 5000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("whatsapp_messages")
        .select("id, direction, body, status, created_at, error, media_type, sent_by")
        .eq("conversation_id", selectedId!)
        .eq("shop_id", shop!.id)
        .order("created_at", { ascending: true })
        .limit(500);
      if (error) throw error;
      return data as unknown as Message[];
    },
  });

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
  const naFilaDaLoja = !!selectedId && !!convs.data && convs.data.some((c) => c.id === selectedId);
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

  // só marca como lida conversa que está na fila da loja em vigor: uma conversa de
  // outra loja (link antigo, troca de loja) não tem o estado de leitura mexido
  useEffect(() => {
    if (!selectedId || !conversaConfirmada) return;
    if (!shop?.id) return;
    void markRead({ data: { conversationId: selectedId, shopId: shop.id } })
      .then(() => qc.invalidateQueries({ queryKey: ["atend-convs", shop?.id] }))
      .catch(() => toast.error("Não foi possível marcar a conversa como lida."));
  }, [selectedId, conversaConfirmada, messages.data?.length, markRead, qc, shop?.id]);

  useEffect(() => {
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [messages.data?.length, selectedId]);

  /**
   * null se a conversa foi selecionada na loja em vigor E é dela (conferido no
   * banco); senão, a recusa. Não depende da fila carregada.
   */
  const RECUSA_CONVERSA = conferindoConversa
    ? conversaDaLoja.isError
      ? "Não foi possível conferir esta conversa agora. Tente de novo em instantes."
      : "Ainda conferindo esta conversa. Tente de novo em instantes."
    : "Essa conversa não é da loja atual. Selecione de novo.";
  // Conferência viva (lida no momento do uso, não no render que começou a ação):
  // o envio de mídia passa por awaits antes de chamar o servidor.
  const conversaLiberadaRef = useRef<string | null>(null);
  conversaLiberadaRef.current =
    !!shop && !!selectedId && lojaDaConversa === shop.id && conversaConfirmada ? selectedId : null;

  function exigirConversaDaLoja(): Promise<never> | null {
    return conversaLiberadaRef.current !== null && conversaLiberadaRef.current === selectedId
      ? null
      : Promise.reject(new Error(RECUSA_CONVERSA));
  }

  const sendMut = useMutation({
    mutationFn: (input: { body: string; clientRequestId: string }) =>
      exigirConversaDaLoja() ??
      send({
        data: {
          conversationId: selectedId!,
          shopId: shop!.id,
          body: input.body,
          clientRequestId: input.clientRequestId,
        },
      }),
    onSuccess: () => {
      setDraft("");
      toast.success("Mensagem adicionada à fila de envio.");
      qc.invalidateQueries({ queryKey: ["atend-msgs", shop?.id, selectedId] });
      qc.invalidateQueries({ queryKey: ["atend-convs", shop?.id] });
    },
    onError: (error: Error) => toast.error(error.message || "Falha ao enfileirar mensagem."),
  });

  const assumeMut = useMutation({
    mutationFn: () =>
      exigirConversaDaLoja() ?? assume({ data: { conversationId: selectedId!, shopId: shop!.id } }),
    onSuccess: () => {
      toast.success("Conversa assumida por você.");
      qc.invalidateQueries({ queryKey: ["atend-convs", shop?.id] });
    },
    onError: (error: Error) => {
      const r = motivoRecusaConversa(error, "Não foi possível assumir agora. Tente de novo.");
      toast.error(r.mensagem);
      if (r.atualizarFila) qc.invalidateQueries({ queryKey: ["atend-convs", shop?.id] });
    },
  });

  const releaseMut = useMutation({
    mutationFn: () =>
      exigirConversaDaLoja() ??
      release({ data: { conversationId: selectedId!, shopId: shop!.id } }),
    onSuccess: () => {
      toast.success("Conversa devolvida para a Sofia.");
      qc.invalidateQueries({ queryKey: ["atend-convs", shop?.id] });
    },
    onError: (error: Error) => {
      const r = motivoRecusaConversa(error, "Não foi possível devolver agora. Tente de novo.");
      toast.error(r.mensagem);
      if (r.atualizarFila) qc.invalidateQueries({ queryKey: ["atend-convs", shop?.id] });
    },
  });

  const suggestMut = useMutation({
    mutationFn: () =>
      exigirConversaDaLoja() ??
      suggestFn({ data: { conversationId: selectedId!, shopId: shop!.id } }),
    onSuccess: (r) => r.ok && setDraft(r.suggestion),
    onError: (error: Error) => toast.error(error.message || "Não foi possível sugerir resposta."),
  });

  const all = useMemo(() => convs.data ?? [], [convs.data]);
  const counts = {
    all: all.length,
    unassigned: all.filter((c) => !c.assigned_to).length,
    mine: user?.id ? all.filter((c) => c.assigned_to === user.id).length : 0,
  };

  const filtered = useMemo(() => {
    let list = all.slice();
    if (filter.kind === "unassigned") list = list.filter((c) => !c.assigned_to);
    else if (filter.kind === "mine" && user?.id)
      list = list.filter((c) => c.assigned_to === user.id);
    if (search.trim()) {
      const s = search.toLowerCase();
      list = list.filter(
        (c) => c.phone.includes(s) || (c.contact_name?.toLowerCase().includes(s) ?? false),
      );
    }
    return list;
  }, [all, filter, search, user?.id]);

  // a da fila (atualizada a cada 8 s) ou, fora dela (link direto, além dos 200 ou
  // de outro status), a própria conversa conferida no banco como desta loja
  // sem selectedId não há conversa: "Voltar" nunca recai num dado antigo
  const selected = selectedId
    ? (all.find((c) => c.id === selectedId) ?? conversaDaLoja.data ?? null)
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

      <div className="grid grid-cols-1 md:grid-cols-4 gap-4 flex-1 min-h-0">
        <Card
          className={cn(
            "md:col-span-1 overflow-hidden border-gold/10 flex flex-col shadow-lg bg-card/50 backdrop-blur-sm",
            colunas.lista,
          )}
        >
          <ConversationList
            conversations={filtered}
            selectedId={selectedId}
            onSelect={abrirConversa}
            search={search}
            onSearchChange={setSearch}
            filter={filter}
            onFilterChange={setFilter}
            counts={counts}
          />
        </Card>

        <Card
          className={cn(
            "md:col-span-2 overflow-hidden border-gold/10 flex flex-col shadow-lg bg-card/50 backdrop-blur-sm",
            !selected && "items-center justify-center text-muted-foreground p-12 text-center",
            colunas.conversa,
          )}
        >
          {selected ? (
            <ChatWindow
              key={`${shop?.id ?? ""}:${selected.id}`}
              selectedConv={selected}
              shopId={shop?.id ?? ""}
              conferirConversa={(id) =>
                conversaLiberadaRef.current === id ? null : RECUSA_CONVERSA
              }
              currentUserId={user?.id ?? null}
              messages={messages.data ?? []}
              draft={draft}
              setDraft={setDraft}
              onSend={() =>
                sendMut.mutate({ body: draft.trim(), clientRequestId: crypto.randomUUID() })
              }
              onRetry={(body) => sendMut.mutate({ body, clientRequestId: crypto.randomUUID() })}
              sendPending={sendMut.isPending}
              onAssume={() => assumeMut.mutate()}
              onRelease={() => releaseMut.mutate()}
              handoffPending={assumeMut.isPending || releaseMut.isPending}
              onSuggest={() => suggestMut.mutate()}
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
                Selecione um cliente na lista ao lado para iniciar o atendimento ou auditar a Sofia.
              </p>
            </div>
          )}
        </Card>

        {selected && shop?.id && (
          <Card
            className={cn(
              "md:col-span-1 overflow-hidden border-gold/10 shadow-lg bg-card/50 backdrop-blur-sm",
              colunas.ficha,
            )}
          >
            <Customer360
              conv={selected}
              shopId={shop.id}
              onAnalyze={() => analyzeMut.mutate(selected.id)}
              analyzing={analyzeMut.isPending}
            />
          </Card>
        )}
      </div>
    </div>
  );
}
