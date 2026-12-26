import { cn } from "@/lib/utils";
import { Search, Inbox } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { TAMANHO_DA_BUSCA } from "@/lib/clientes/busca-de-cliente";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Conv } from "./types";
import { formatTimeLocal } from "@/lib/comum/datetime";
import { avisoParaEquipe, rotuloDoAviso } from "@/lib/atendimento/aviso-para-equipe";

/** Filtro da caixa de atendimento. União fechada: a página que o controla usa
 *  exatamente estes valores, e alargá-los para `string` deixava o componente
 *  aceitar um estado que o consumidor não sabe representar. */
type ConversationFilterKind = "all" | "mine" | "unassigned" | "dept";
type ConversationFilter = { kind: ConversationFilterKind; deptId?: string };

const FILTER_KINDS: readonly ConversationFilterKind[] = ["all", "mine", "unassigned", "dept"];

/** As abas devolvem `string`; só um valor conhecido vira filtro. */
function toFilterKind(value: string): ConversationFilterKind {
  return (FILTER_KINDS as readonly string[]).includes(value)
    ? (value as ConversationFilterKind)
    : "all";
}

interface ConversationListProps {
  conversations: Conv[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  search: string;
  onSearchChange: (val: string) => void;
  filter: ConversationFilter;
  onFilterChange: (filter: ConversationFilter) => void;
  /** total de cada aba no banco; `null` enquanto não se sabe */
  counts: { all: number; unassigned: number; mine: number } | null;
  /** há conversas além das mostradas */
  temMais: boolean;
  carregando: boolean;
  erro: boolean;
  tentando: boolean;
  onTentar: () => void;
  carregandoMais: boolean;
  onCarregarMais: () => void;
  /** shops.timezone: a hora da última mensagem é a da loja */
  fuso: string | undefined;
}

export function ConversationList({
  conversations,
  selectedId,
  onSelect,
  search,
  onSearchChange,
  filter,
  onFilterChange,
  counts,
  temMais,
  carregando,
  erro,
  tentando,
  onTentar,
  carregandoMais,
  onCarregarMais,
  fuso,
}: ConversationListProps) {
  const emBusca = !!search.trim();
  return (
    <div className="flex flex-col h-full bg-card border-r border-gold/10">
      {/* a lista é o painel das abas: sem ele, a aba escolhida aponta (aria-controls)
          para um elemento que não existe */}
      <Tabs
        value={filter.kind}
        onValueChange={(v) => onFilterChange({ kind: toFilterKind(v) })}
        className="flex min-h-0 flex-1 flex-col"
      >
        <div className="p-4 space-y-4">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Buscar contato..."
              aria-label="Buscar contato"
              value={search}
              maxLength={TAMANHO_DA_BUSCA}
              onChange={(e) => onSearchChange(e.target.value)}
              className="pl-9 bg-muted/30"
            />
          </div>

          <TabsList className="grid grid-cols-3 w-full bg-muted/30 border border-gold/5">
            <TabsTrigger
              value="all"
              className="text-xs data-[state=active]:bg-gold data-[state=active]:text-gold-foreground"
            >
              Todos{counts ? ` (${counts.all})` : ""}
            </TabsTrigger>
            <TabsTrigger
              value="mine"
              className="text-xs data-[state=active]:bg-gold data-[state=active]:text-gold-foreground"
            >
              Meus{counts ? ` (${counts.mine})` : ""}
            </TabsTrigger>
            <TabsTrigger
              value="unassigned"
              className="text-xs data-[state=active]:bg-gold data-[state=active]:text-gold-foreground"
            >
              Fila{counts ? ` (${counts.unassigned})` : ""}
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent
          value={filter.kind}
          className="mt-0 flex-1 overflow-y-auto custom-scrollbar focus-visible:ring-inset focus-visible:ring-offset-0"
        >
          {erro ? (
            <AvisoDeErro
              className="m-3"
              mensagem="Não foi possível carregar as conversas."
              onTentar={onTentar}
              tentando={tentando}
            />
          ) : null}
          {conversations.length === 0 ? (
            erro ? null : (
              <div
                className="flex flex-col items-center justify-center h-40 text-muted-foreground p-4 text-center"
                role="status"
              >
                <Inbox className="h-8 w-8 mb-2 opacity-20" aria-hidden="true" />
                <p className="text-sm">
                  {carregando ? "Carregando conversas…" : "Nenhuma conversa encontrada"}
                </p>
              </div>
            )
          ) : (
            conversations.map((conv) => (
              <button
                key={conv.id}
                onClick={() => onSelect(conv.id)}
                className={cn(
                  "w-full p-4 text-left border-b border-gold/5 transition-[color,background-color,border-color,box-shadow,opacity,transform] hover:bg-gold/5 relative group",
                  selectedId === conv.id ? "bg-gold/10 border-r-4 border-r-gold" : "",
                )}
              >
                <div className="flex justify-between items-start mb-1">
                  <span className="font-semibold text-sm truncate max-w-[140px]">
                    {conv.contact_name || conv.phone}
                  </span>
                  <span className="text-xs text-muted-foreground whitespace-nowrap">
                    {formatTimeLocal(conv.last_message_at, fuso)}
                  </span>
                </div>

                <p className="text-xs text-muted-foreground line-clamp-1 mb-2">
                  {conv.last_message_preview || "Sem mensagens"}
                </p>

                <div className="flex items-center gap-2 flex-wrap">
                  {conv.unread_count > 0 && (
                    <Badge className="h-5 min-w-5 justify-center bg-gold text-gold-foreground text-xs">
                      {conv.unread_count}
                    </Badge>
                  )}
                  {conv.human_requested && (
                    <Badge variant="destructive" className="h-5 text-xs animate-pulse">
                      Pediu atendente
                    </Badge>
                  )}
                  {avisoParaEquipe(conv) && (
                    <Badge
                      variant="outline"
                      className="h-5 border-status-aviso/40 bg-status-aviso-bg text-status-aviso-fg text-xs"
                      title={avisoParaEquipe(conv) ?? undefined}
                    >
                      {rotuloDoAviso(avisoParaEquipe(conv) ?? "")}
                    </Badge>
                  )}
                  {conv.ai_temperature === "hot" && (
                    <Badge
                      variant="outline"
                      className="h-5 border-status-faltou/30 text-status-faltou-fg bg-status-faltou-bg text-xs"
                    >
                      QUENTE
                    </Badge>
                  )}
                </div>
              </button>
            ))
          )}
          {temMais && emBusca ? (
            <p className="p-3 text-xs text-muted-foreground">
              Há mais conversas: continue digitando para achar.
            </p>
          ) : null}
          {temMais && !emBusca ? (
            <div className="p-3">
              <Button
                type="button"
                variant="outline"
                className="w-full"
                disabled={carregandoMais}
                onClick={onCarregarMais}
              >
                {carregandoMais ? "Carregando…" : "Carregar mais conversas"}
              </Button>
            </div>
          ) : null}
        </TabsContent>
      </Tabs>
    </div>
  );
}
