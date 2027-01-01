import { createFileRoute } from "@tanstack/react-router";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Send } from "lucide-react";
import ReactMarkdown from "react-markdown";

import { useActiveShop } from "@/hooks/use-active-shop";
import { useUserContexts } from "@/hooks/use-contexts";
import { getSofiaThreadMessages } from "@/lib/sofia/sofia-threads.functions";
import { CartaoPreviaWhatsapp } from "@/components/sofia/previa-whatsapp";
import { previasDaConversa } from "@/components/sofia/previa-whatsapp-dados";
import { CartaoPreviaAcao } from "@/components/sofia/previa-acao";
import { previasAcaoDaConversa } from "@/components/sofia/previa-acao-dados";
import { supabase } from "@/integrations/supabase/client";
import { Card } from "@/components/ui/card";
import { SofiaEmBreve } from "@/components/sofia/sofia-em-breve";
import { PERSONAS_DA_SOFIA } from "@/lib/sofia/sofia-personas";
import { TELAS_INTERNAS_DA_SOFIA_LIBERADAS } from "@/lib/sofia/sofia-telas-internas";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { relogioDaLoja } from "@/lib/shop-clock";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

export const Route = createFileRoute("/_authenticated/admin/sofia/$threadId")({
  component: PaginaDaConversaDaSofia,
});

function PaginaDaConversaDaSofia() {
  return TELAS_INTERNAS_DA_SOFIA_LIBERADAS ? <SofiaThreadPage /> : <SofiaEmBreve />;
}

function SofiaThreadPage() {
  const doRamo = useTextoDoRamo();
  const { threadId } = Route.useParams();
  const { contexts } = useUserContexts();
  // sem contexto ativo, só a loja ÚNICA possível (nunca a "primeira" de várias)
  const { shop } = useActiveShop();
  // Esta tela é de conversa de LOJA: a loja é a resolvida para a tela (a mesma em
  // toda a página). Conversa de plataforma (sem loja) não abre aqui.
  const contextShopId = shop?.id ?? null;
  // o papel enviado ao chat é o DESTA loja (o contexto ativo pode ser de outra),
  // com precedência fixa (não a ordem da lista): dona/gerente > recepção >
  // profissional > cliente. O servidor confere de novo (resolveContext).
  const daLoja = contextShopId
    ? contexts.filter((c) => c.shopId === contextShopId && c.kind !== "platform")
    : [];
  const ehAdmin = daLoja.some((c) => c.kind === "admin" && c.role !== "reception");
  const ehRecepcao = daLoja.some((c) => c.kind === "admin" && c.role === "reception");
  const ehProfissional = daLoja.some((c) => c.kind === "professional");
  const serverContext: "customer" | "professional" | "reception" | "owner" = ehAdmin
    ? "owner"
    : ehRecepcao
      ? "reception"
      : ehProfissional
        ? "professional"
        : "customer";
  const defaultPersona =
    serverContext === "professional"
      ? "operations"
      : serverContext === "reception"
        ? "reception"
        : "default";
  const [persona, setPersona] = useState(defaultPersona);
  // Keep persona in sync if user switches context mid-session.
  useEffect(() => {
    setPersona(defaultPersona);
  }, [defaultPersona]);
  const [draft, setDraft] = useState("");
  // troca de loja: o rascunho digitado era para a loja anterior
  const [lojaDoRascunho, setLojaDoRascunho] = useState(contextShopId);
  if (contextShopId && contextShopId !== lojaDoRascunho) {
    setLojaDoRascunho(contextShopId);
    setDraft("");
  }
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const chatRuntimeRef = useRef({
    accessToken: null as string | null,
    threadId,
    shopId: null as string | null,
    persona,
    context: serverContext,
  });

  chatRuntimeRef.current = {
    accessToken,
    threadId,
    shopId: contextShopId,
    persona,
    context: serverContext,
  };

  // A conversa é desta loja? (a thread é da pessoa; shop_id nulo = conversa geral)
  const lojaDaConversa = useQuery({
    queryKey: ["sofia-thread-loja", threadId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("sofia_threads")
        .select("shop_id")
        .eq("id", threadId)
        .maybeSingle();
      if (error) throw error;
      return data ?? null;
    },
  });
  const conversaLiberada =
    !!contextShopId &&
    !!lojaDaConversa.data &&
    // só a conversa DESTA loja (a de plataforma, sem loja, não abre nesta tela)
    lojaDaConversa.data.shop_id === contextShopId;
  const conversaDeOutraLoja = !!lojaDaConversa.data && !conversaLiberada && !!contextShopId;
  const conversaSumiu = lojaDaConversa.isSuccess && lojaDaConversa.data === null;

  // Fetch initial messages for this thread
  const loadMessages = useServerFn(getSofiaThreadMessages);
  const initialMessages = useQuery({
    // histórico preso à loja: na troca A→B o da A não é reaproveitado
    queryKey: ["sofia-thread", contextShopId, threadId],
    queryFn: () => loadMessages({ data: { threadId, shopId: contextShopId! } }),
    enabled: conversaLiberada,
  });
  // a conferência falhou, ou o servidor recusou o histórico (ex.: sem vínculo com a loja)
  const conferenciaFalhou = lojaDaConversa.isError || initialMessages.isError;
  // só envia com a conversa conferida e o histórico aceito pelo servidor
  // e com o papel já conhecido (contextos carregados com entrada para a loja, ou plataforma)
  const papelConhecido = daLoja.length > 0;
  // e só depois de o histórico chegar (enviar antes faria o histórico sobrescrever o turno novo)
  const envioLiberado = conversaLiberada && initialMessages.isSuccess && papelConhecido;

  // Get supabase session token for /api/sofia/chat auth
  useEffect(() => {
    supabase.auth
      .getSession()
      .then(({ data }) => setAccessToken(data.session?.access_token ?? null));
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) =>
      setAccessToken(s?.access_token ?? null),
    );
    return () => sub.subscription.unsubscribe();
  }, []);

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: "/api/sofia/chat",
        headers: (): Record<string, string> => {
          const token = chatRuntimeRef.current.accessToken;
          return token ? { Authorization: `Bearer ${token}` } : {};
        },
        // só a mensagem nova: o servidor lê o histórico do banco
        prepareSendMessagesRequest: ({ messages: todas }) => {
          const current = chatRuntimeRef.current;
          return {
            body: {
              messages: todas.slice(-1),
              threadId: current.threadId,
              shopId: current.shopId,
              persona: current.persona,
              context: current.context,
            },
          };
        },
      }),
    [],
  );

  const { messages, sendMessage, status, setMessages, error } = useChat({
    // estado do chat também preso à loja (id novo = conversa nova na memória)
    id: `${contextShopId ?? "sem-loja"}:${threadId}`,
    transport,
  });

  // Seed messages once initial query loads
  useEffect(() => {
    if (initialMessages.data) {
      setMessages(
        initialMessages.data.map((m, i) => ({
          id: `db-${i}`,
          role: m.role,
          parts: m.parts as UIMessage["parts"],
        })),
      );
    }
  }, [initialMessages.data, setMessages]);

  // Auto-scroll on new messages
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, status]);

  // Focus input on mount + when idle
  useEffect(() => {
    if (status === "ready") inputRef.current?.focus();
  }, [status, threadId]);

  const isBusy = status === "submitted" || status === "streaming";
  // um cartão de prévia por nonce em TODA a conversa
  const previas = useMemo(() => previasDaConversa(messages), [messages]);
  // prévias de agendar, cancelar e remarcar (um cartão por nonce)
  const previasAcao = useMemo(() => previasAcaoDaConversa(messages), [messages]);

  return (
    <Card className="flex flex-col h-[600px]">
      <div className="flex items-center justify-between gap-2 border-b border-border p-3">
        <div className="text-sm text-muted-foreground">Persona</div>
        <Select value={persona} onValueChange={setPersona}>
          <SelectTrigger className="w-[180px] h-8">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PERSONAS_DA_SOFIA.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-3">
        {conferenciaFalhou && (
          <div
            role="alert"
            className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm"
          >
            Não foi possível abrir esta conversa agora. Recarregue a página para tentar de novo.
          </div>
        )}
        {conversaSumiu && (
          <div role="alert" className="rounded-md border border-border bg-muted px-3 py-2 text-sm">
            Conversa não encontrada (ela pode ter sido apagada).
          </div>
        )}
        {!contextShopId && !conversaSumiu && (
          <div role="status" className="rounded-md border border-border bg-muted px-3 py-2 text-sm">
            Escolha o estabelecimento para conversar com a Sofia.
          </div>
        )}
        {conversaDeOutraLoja && (
          <div role="alert" className="rounded-md border border-border bg-muted px-3 py-2 text-sm">
            Esta conversa é de outro estabelecimento. Abra as conversas da Sofia do estabelecimento
            atual para continuar.
          </div>
        )}
        {initialMessages.isLoading && (
          <div className="text-sm text-muted-foreground flex items-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin" /> Carregando histórico...
          </div>
        )}
        {messages.length === 0 && !initialMessages.isLoading && conversaLiberada && (
          <div className="text-sm text-muted-foreground">
            Olá! Sou a <strong>Sofia</strong>
            {doRamo(". Pergunte sobre agenda, clientes, financeiro ou peça sugestões.")}
          </div>
        )}
        {messages.map((m) => {
          const text = m.parts.map((p) => (p.type === "text" ? p.text : "")).join("");
          const toolCalls = m.parts.filter((p) => p.type?.startsWith("tool-"));
          return (
            <div
              key={m.id}
              className={cn("flex", m.role === "user" ? "justify-end" : "justify-start")}
            >
              <div
                className={cn(
                  "max-w-[80%] rounded-lg px-3 py-2 text-sm prose prose-sm dark:prose-invert prose-p:my-1",
                  m.role === "user" ? "bg-primary text-primary-foreground" : "bg-muted",
                )}
              >
                {toolCalls.length > 0 && (
                  <div className="text-xs opacity-60 mb-1">
                    {toolCalls.length} consulta(s) executada(s)
                  </div>
                )}
                <ReactMarkdown>{text || "..."}</ReactMarkdown>
                {m.role === "assistant" &&
                  (previas.get(m.id) ?? []).map((p) => (
                    <CartaoPreviaWhatsapp
                      key={p.nonce}
                      previa={p}
                      shopId={contextShopId}
                      threadId={threadId}
                    />
                  ))}
                {m.role === "assistant" &&
                  (previasAcao.get(m.id) ?? []).map((p) => (
                    <CartaoPreviaAcao
                      key={p.nonce}
                      previa={p}
                      shopId={contextShopId}
                      fuso={relogioDaLoja(shop)}
                      threadId={threadId}
                    />
                  ))}
              </div>
            </div>
          );
        })}
        {status === "submitted" && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Sofia está pensando...
          </div>
        )}
        {status === "error" && error && (
          <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {mensagemDeErroParaTela(error, "Falha ao chamar a Sofia. Tente de novo.")}
          </div>
        )}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          const text = draft.trim();
          if (!text || isBusy || !envioLiberado) return;
          sendMessage({ text });
          setDraft("");
        }}
        className="border-t border-border p-3 flex gap-2"
      >
        <Input
          ref={inputRef}
          placeholder={doRamo("Pergunte algo: 'quais clientes reativar?', 'receita do mês'...")}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          disabled={isBusy || !accessToken || !envioLiberado}
        />
        <Button
          type="submit"
          disabled={isBusy || !draft.trim() || !accessToken || !envioLiberado}
          aria-label="Enviar pergunta"
        >
          <Send className="h-4 w-4" />
        </Button>
      </form>
    </Card>
  );
}
