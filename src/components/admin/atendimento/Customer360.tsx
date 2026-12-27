import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { RefreshCw, Loader2, Trophy, Brain } from "lucide-react";
import { Conv } from "./types";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

interface Customer360Props {
  conv: Conv;
  shopId: string;
  onAnalyze: () => void;
  analyzing: boolean;
}

const TIER_COLORS: Record<string, string> = {
  bronze: "bg-nivel-bronze/20 text-foreground border-nivel-bronze/50",
  silver: "bg-nivel-prata/20 text-foreground border-nivel-prata/50",
  gold: "bg-nivel-ouro/20 text-foreground border-nivel-ouro/50",
  black: "bg-nivel-black/20 text-foreground border-nivel-black/50",
};

const TEMP_META: Record<string, { label: string; cls: string }> = {
  cold: { label: "Frio", cls: "bg-status-info-bg text-status-info-fg border-status-info/30" },
  warm: { label: "Morno", cls: "bg-status-aviso-bg text-status-aviso-fg border-status-aviso/30" },
  hot: {
    label: "Quente",
    cls: "bg-status-faltou-bg text-status-faltou-fg border-status-faltou/30",
  },
};

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

// Números reais do cliente vinculado à conversa: atendimentos concluídos e
// ticket médio da view client_intelligence; faltas de clients. Sem cliente
// vinculado (contato novo), não há número para mostrar.
function useStatusCrm(clientId: string | null, shopId: string) {
  return useQuery({
    queryKey: ["atendimento-status-crm", shopId, clientId],
    enabled: !!clientId,
    queryFn: async () => {
      const [intel, cli] = await Promise.all([
        supabase
          .from("client_intelligence")
          .select("visits, ticket_medio")
          .eq("shop_id", shopId)
          .eq("client_id", clientId!)
          .maybeSingle(),
        supabase
          .from("clients")
          .select("total_no_shows")
          .eq("shop_id", shopId)
          .eq("id", clientId!)
          .maybeSingle(),
      ]);
      if (intel.error) throw intel.error;
      if (cli.error) throw cli.error;
      // sem linha em qualquer das duas fontes = a política esconde o cliente deste
      // papel (ex.: profissional); a view tem linha para todo cliente da loja, então
      // ausência ali também é permissão. Nunca mostrar zero no lugar de "não posso ver".
      if (!cli.data || !intel.data) return null;
      return {
        visitas: Number(intel.data?.visits ?? 0),
        ticketMedio: Number(intel.data?.ticket_medio ?? 0),
        faltas: Number(cli.data?.total_no_shows ?? 0),
      };
    },
  });
}

export function Customer360({ conv, shopId, onAnalyze, analyzing }: Customer360Props) {
  const doRamo = useTextoDoRamo();
  const temp = conv.ai_temperature ? TEMP_META[conv.ai_temperature] : null;
  const crm = useStatusCrm(conv.client_id, shopId);

  return (
    <div className="flex flex-col h-full bg-card border-l border-gold/10 overflow-y-auto custom-scrollbar p-4 space-y-6">
      <div className="space-y-1">
        <h3 className="text-xs font-bold text-muted-foreground flex items-center gap-2">
          <Brain className="h-3 w-3 text-gold-ink" /> Inteligência Sofia
        </h3>
        <div className="flex items-center justify-between">
          <span className="text-2xl font-bold">{conv.ai_score ?? "--"}</span>
          <Button
            size="icon"
            variant="ghost"
            className="h-7 w-7 text-gold-ink hover:bg-gold/10"
            onClick={onAnalyze}
            disabled={analyzing}
            aria-label="Atualizar a análise da Sofia"
          >
            <RefreshCw className={cn("h-4 w-4", analyzing && "animate-spin")} />
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div
          className={cn(
            "p-2 rounded-lg border text-center space-y-1",
            temp?.cls || "border-gold/5 bg-muted/30",
          )}
        >
          <span className="text-xs font-bold opacity-70">Temperatura</span>
          <div className="text-xs font-bold flex items-center justify-center gap-1">
            {temp?.label || "Indefinida"}
          </div>
        </div>
        <div
          className={cn(
            "p-2 rounded-lg border text-center space-y-1",
            conv.ai_tier ? TIER_COLORS[conv.ai_tier] : "border-gold/5 bg-muted/30",
          )}
        >
          <span className="text-xs font-bold opacity-70">Nível</span>
          <div className="text-xs font-bold flex items-center justify-center gap-1">
            <Trophy className="h-3 w-3" /> {conv.ai_tier || "Padrão"}
          </div>
        </div>
      </div>

      <div className="space-y-2">
        <h4 className="text-xs font-bold text-muted-foreground">Resumo Executivo</h4>
        <div className="p-3 bg-muted/30 border border-gold/5 rounded-lg text-xs leading-relaxed text-muted-foreground italic">
          "
          {conv.ai_memory_summary ||
            "Sofia ainda não gerou um perfil comportamental para este contato."}
          "
        </div>
      </div>

      <div className="space-y-3 pt-4 border-t border-gold/10">
        <h4 className="text-xs font-bold text-muted-foreground">Status CRM</h4>
        {!conv.client_id ? (
          <p className="text-xs text-muted-foreground">
            {doRamo("Contato ainda sem cadastro de cliente neste estabelecimento.")}
          </p>
        ) : crm.isLoading ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="h-3 w-3 animate-spin" /> Carregando…
          </div>
        ) : crm.isError ? (
          <p className="text-xs text-status-faltou-fg">Não foi possível carregar o histórico.</p>
        ) : !crm.data ? (
          <p className="text-xs text-muted-foreground">
            {doRamo(
              "O histórico do cliente fica visível para a administração, a gerência e a recepção.",
            )}
          </p>
        ) : (
          <div className="space-y-2">
            <div className="flex justify-between text-xs">
              <span className="text-muted-foreground">Atendimentos concluídos</span>
              <span className="font-bold">{crm.data.visitas}</span>
            </div>
            <div className="flex justify-between text-xs">
              <span className="text-muted-foreground">Faltas</span>
              <span className="font-bold text-status-faltou-fg">{crm.data.faltas}</span>
            </div>
            <div className="flex justify-between text-xs">
              <span className="text-muted-foreground">Ticket médio</span>
              <span className="font-bold text-status-sucesso-fg">
                {crm.data.visitas > 0 ? brl(crm.data.ticketMedio) : "—"}
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
