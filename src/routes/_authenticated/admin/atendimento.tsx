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
import { useCurrentShop } from "@/hooks/use-current-shop";
import { useUserContexts } from "@/hooks/use-contexts";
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
  const { active: activeCtx } = useUserContexts();
  const { shop } = useCurrentShop(user?.id, activeCtx?.shopId);
  const qc = useQueryClient();
  const send = useServerFn(sendWhatsAppReply);
  const markRead = useServerFn(markConversationRead);
  const analyze = useServerFn(analyzeContactAI);
  const analyzeMut = useMutation({
    mutationFn: (cid: string) => analyze({ data: { conversation_id: cid, force: true } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["atend-convs"] }),
  });

  const assume = useServerFn(assumeConversation);
  const release = useServerFn(releaseConversation);
  const suggestFn = useServerFn(suggestConversationReply);

  const [selectedId, setSelectedId] = useState<string | null>(searchParams.conversation ?? null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<{
    kind: "all" | "unassigned" | "mine" | "dept";
    deptId?: string;
  }>({ kind: "all" });
  const [draft, setDraft] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (searchParams.conversation) setSelectedId(searchParams.conversation);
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

  useEffect(() => {
    if (!selectedId) return;
    void markRead({ data: { conversationId: selectedId } })
      .then(() => qc.invalidateQueries({ queryKey: ["atend-convs", shop?.id] }))
      .catch(() => toast.error("Não foi possível marcar a conversa como lida."));
  }, [selectedId, messages.data?.length, markRead, qc, shop?.id]);

  useEffect(() => {
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [messages.data?.length, selectedId]);

  const sendMut = useMutation({
    mutationFn: (input: { body: string; clientRequestId: string }) =>
      send({
        data: {
          conversationId: selectedId!,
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
    mutationFn: () => assume({ data: { conversationId: selectedId! } }),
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
    mutationFn: () => release({ data: { conversationId: selectedId! } }),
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
    mutationFn: () => suggestFn({ data: { conversationId: selectedId! } }),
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

  const selected = all.find((c) => c.id === selectedId) ?? null;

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

      <div className="grid grid-cols-1 md:grid-cols-4 gap-4 flex-1 min-h-0">
        <Card className="md:col-span-1 overflow-hidden border-gold/10 flex flex-col shadow-lg bg-card/50 backdrop-blur-sm">
          <ConversationList
            conversations={filtered}
            selectedId={selectedId}
            onSelect={setSelectedId}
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
          )}
        >
          {selected ? (
            <ChatWindow
              selectedConv={selected}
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
          <Card className="md:col-span-1 overflow-hidden border-gold/10 shadow-lg bg-card/50 backdrop-blur-sm">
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
