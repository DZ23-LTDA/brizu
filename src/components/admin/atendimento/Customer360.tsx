import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Bot, RefreshCw, Loader2, Thermometer, Trophy, Brain } from "lucide-react";
import { Conv } from "./types";

interface Customer360Props {
  conv: Conv;
  onAnalyze: () => void;
  analyzing: boolean;
}

const TIER_COLORS: Record<string, string> = {
  bronze: "bg-amber-700/20 text-amber-700 border-amber-700/30",
  silver: "bg-slate-400/20 text-slate-600 border-slate-400/30",
  gold: "bg-yellow-500/20 text-yellow-700 border-yellow-500/30",
  black: "bg-zinc-900/20 text-zinc-900 dark:text-zinc-100 border-zinc-700/30",
};

const TEMP_META: Record<string, { label: string; cls: string; icon: string }> = {
  cold: { label: "Frio", cls: "bg-sky-500/20 text-sky-700 border-sky-500/30", icon: "🔵" },
  warm: { label: "Morno", cls: "bg-amber-500/20 text-amber-700 border-amber-700/30", icon: "🟡" },
  hot: { label: "Quente", cls: "bg-rose-500/20 text-rose-700 border-rose-500/30", icon: "🔴" },
};

export function Customer360({ conv, onAnalyze, analyzing }: Customer360Props) {
  const temp = conv.ai_temperature ? TEMP_META[conv.ai_temperature] : null;

  return (
    <div className="flex flex-col h-full bg-card border-l border-gold/10 overflow-y-auto custom-scrollbar p-4 space-y-6">
      <div className="space-y-1">
        <h3 className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground flex items-center gap-2">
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
          <span className="text-[9px] uppercase font-bold opacity-70">Temperatura</span>
          <div className="text-xs font-bold flex items-center justify-center gap-1">
            {temp?.icon} {temp?.label || "Indefinida"}
          </div>
        </div>
        <div
          className={cn(
            "p-2 rounded-lg border text-center space-y-1",
            conv.ai_tier ? TIER_COLORS[conv.ai_tier] : "border-gold/5 bg-muted/30",
          )}
        >
          <span className="text-[9px] uppercase font-bold opacity-70">Nível</span>
          <div className="text-xs font-bold flex items-center justify-center gap-1 uppercase">
            <Trophy className="h-3 w-3" /> {conv.ai_tier || "Padrão"}
          </div>
        </div>
      </div>

      <div className="space-y-2">
        <h4 className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
          Resumo Executivo
        </h4>
        <div className="p-3 bg-muted/30 border border-gold/5 rounded-lg text-xs leading-relaxed text-muted-foreground italic">
          "
          {conv.ai_memory_summary ||
            "Sofia ainda não gerou um perfil comportamental para este contato."}
          "
        </div>
      </div>

      <div className="space-y-3 pt-4 border-t border-gold/10">
        <h4 className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
          Status CRM
        </h4>
        <div className="space-y-2">
          <div className="flex justify-between text-xs">
            <span className="text-muted-foreground">Agendamentos</span>
            <span className="font-bold">12</span>
          </div>
          <div className="flex justify-between text-xs">
            <span className="text-muted-foreground">No-shows</span>
            <span className="font-bold text-rose-700 dark:text-rose-400">0</span>
          </div>
          <div className="flex justify-between text-xs">
            <span className="text-muted-foreground">Ticket Médio</span>
            <span className="font-bold text-emerald-700 dark:text-emerald-400">R$ 85,00</span>
          </div>
        </div>
      </div>
    </div>
  );
}
