import { createFileRoute } from "@tanstack/react-router";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Send } from "lucide-react";
import ReactMarkdown from "react-markdown";

import { useAuth } from "@/hooks/use-auth";
import { useCurrentShop } from "@/hooks/use-current-shop";
import { useUserContexts } from "@/hooks/use-contexts";
import { getSofiaThreadMessages } from "@/lib/sofia-threads.functions";
import { supabase } from "@/integrations/supabase/client";
import { Card } from "@/components/ui/card";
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

export const Route = createFileRoute("/_authenticated/admin/sofia/$threadId")({
  component: SofiaThreadPage,
});

const PERSONAS = [
  { id: "default", label: "Padrão" },
  { id: "reception", label: "Recepção" },
  { id: "finance", label: "Financeiro" },
  { id: "marketing", label: "Marketing" },
  { id: "growth", label: "Crescimento" },
  { id: "operations", label: "Operações" },
];

function SofiaThreadPage() {
  const { threadId } = Route.useParams();
  const { user } = useAuth();
  const { active: activeCtx } = useUserContexts();
  const { shop } = useCurrentShop(user?.id, activeCtx?.shopId);
  // Context-aware: active context's shopId wins; persona defaults from context kind.
  const contextShopId = activeCtx?.shopId ?? shop?.id ?? null;
  // Map active context kind/role → server context (FASE 102)
  const serverContext: "customer" | "professional" | "reception" | "owner" | "platform_admin" =
    activeCtx?.kind === "platform"
      ? "platform_admin"
      : activeCtx?.kind === "professional"
        ? "professional"
        : activeCtx?.kind === "customer"
          ? "customer"
          : activeCtx?.role === "reception"
            ? "reception"
            : "owner";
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

  // Fetch initial messages for this thread
  const loadMessages = useServerFn(getSofiaThreadMessages);
  const initialMessages = useQuery({
    queryKey: ["sofia-thread", threadId],
    queryFn: () => loadMessages({ data: { threadId } }),
  });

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
        body: () => {
          const current = chatRuntimeRef.current;
          return {
            threadId: current.threadId,
            shopId: current.shopId,
            persona: current.persona,
            context: current.context,
          };
        },
      }),
    [],
  );

  const { messages, sendMessage, status, setMessages, error } = useChat({
    id: threadId,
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

  return (
    <Card className="flex flex-col h-[600px]">
      <div className="flex items-center justify-between gap-2 border-b border-border p-3">
        <div className="text-sm text-muted-foreground">Persona</div>
        <Select value={persona} onValueChange={setPersona}>
          <SelectTrigger className="w-[180px] h-8">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PERSONAS.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-3">
        {initialMessages.isLoading && (
          <div className="text-sm text-muted-foreground flex items-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin" /> Carregando histórico...
          </div>
        )}
        {messages.length === 0 && !initialMessages.isLoading && (
          <div className="text-sm text-muted-foreground">
            Olá! Sou a <strong>Sofia</strong>. Pergunte sobre agenda, clientes, financeiro ou peça
            sugestões.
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
                    🔧 {toolCalls.length} consulta(s) executada(s)
                  </div>
                )}
                <ReactMarkdown>{text || "..."}</ReactMarkdown>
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
            Falha ao chamar a Sofia: {error.message}
          </div>
        )}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          const text = draft.trim();
          if (!text || isBusy) return;
          sendMessage({ text });
          setDraft("");
        }}
        className="border-t border-border p-3 flex gap-2"
      >
        <Input
          ref={inputRef}
          placeholder="Pergunte algo: 'quais clientes reativar?', 'receita do mês'..."
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          disabled={isBusy || !accessToken}
        />
        <Button type="submit" disabled={isBusy || !draft.trim() || !accessToken}>
          <Send className="h-4 w-4" />
        </Button>
      </form>
    </Card>
  );
}
