import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Calendar, Star, History, Wallet, ChevronRight, Scissors, Award } from "lucide-react";
import { formatMoney } from "@/lib/format";

type ClienteData = {
  nome: string;
  proximo: {
    data: string;
    hora: string;
    servico: string;
    profissional: string;
  } | null;
  fidelidade: {
    pontos: number;
    meta: number;
  };
  cashback: number;
  favoritos: string[];
  historico: {
    servico: string;
    data: string;
    valor: number;
  }[];
};

export function ClienteAppView({ data, demo = false }: { data: ClienteData; demo?: boolean }) {
  const progress = (data.fidelidade.pontos / data.fidelidade.meta) * 100;

  return (
    <div className="flex flex-col h-full bg-background text-foreground overflow-hidden rounded-[2.5rem] border-[8px] border-muted shadow-2xl max-w-[320px] mx-auto">
      {/* App Header */}
      <div className="bg-primary p-6 pt-10 text-primary-foreground relative overflow-hidden">
        <div className="absolute top-0 right-0 w-32 h-32 bg-white/5 rounded-full -mr-16 -mt-16" />
        <div className="relative z-10 space-y-1">
          <p className="text-xs font-medium opacity-80 uppercase tracking-widest">Bem-vindo(a),</p>
          <h3 className="text-2xl font-black tracking-tight">{data.nome} 👋</h3>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4 pb-20">
        {/* Next Appointment Card */}
        {data.proximo && (
          <Card className="p-4 border-l-4 border-l-gold bg-card shadow-sm hover:shadow-md transition-shadow cursor-default">
            <div className="flex justify-between items-start mb-3">
              <div className="flex items-center gap-2">
                <Calendar className="w-4 h-4 text-gold-ink" />
                <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                  Próximo Horário
                </span>
              </div>
              <Badge className="bg-gold/20 text-gold-foreground border-none text-[8px] font-bold">
                CONFIRMADO
              </Badge>
            </div>
            <div className="space-y-1">
              <h4 className="font-bold text-sm">{data.proximo.servico}</h4>
              <p className="text-xs text-muted-foreground">{data.proximo.profissional}</p>
              <div className="flex items-center gap-2 mt-2 text-xs font-black text-primary uppercase tracking-tighter">
                <span>{data.proximo.data}</span>
                <span className="w-1 h-1 rounded-full bg-muted-foreground/30" />
                <span>{data.proximo.hora}</span>
              </div>
            </div>
          </Card>
        )}

        {/* Loyalty Program */}
        <Card className="p-4 bg-primary text-primary-foreground border-none shadow-lg overflow-hidden relative">
          <div className="absolute bottom-0 right-0 opacity-10 translate-x-4 translate-y-4">
            <Award className="w-24 h-24" />
          </div>
          <div className="relative z-10">
            <div className="flex justify-between items-center mb-4">
              <span className="text-[10px] font-black uppercase tracking-widest opacity-80">
                Cartão Fidelidade
              </span>
              <Star className="w-4 h-4 text-gold-ink fill-gold" />
            </div>
            <div className="space-y-2">
              <div className="flex justify-between items-end">
                <div className="text-2xl font-black">{data.fidelidade.pontos}</div>
                <div className="text-[10px] opacity-60">Meta: {data.fidelidade.meta} pts</div>
              </div>
              <div className="h-2 w-full bg-white/10 rounded-full overflow-hidden">
                <div
                  className="h-full bg-gold transition-all duration-500"
                  style={{ width: `${Math.min(100, progress)}%` }}
                />
              </div>
              <p className="text-[9px] opacity-70 leading-tight">
                Faltam {data.fidelidade.meta - data.fidelidade.pontos} pontos para seu próximo corte
                grátis!
              </p>
            </div>
          </div>
        </Card>

        {/* Fast Actions */}
        <div className="grid grid-cols-2 gap-3">
          <Card className="p-3 bg-card border-border flex flex-col items-center justify-center gap-2 text-center hover:bg-muted/50 transition-colors cursor-default">
            <div className="w-10 h-10 rounded-full bg-gold/10 flex items-center justify-center">
              <Wallet className="w-5 h-5 text-gold-ink" />
            </div>
            <div className="space-y-0.5">
              <p className="text-[9px] font-bold text-muted-foreground uppercase">Cashback</p>
              <p className="text-xs font-black text-primary">{formatMoney(data.cashback)}</p>
            </div>
          </Card>
          <Card className="p-3 bg-card border-border flex flex-col items-center justify-center gap-2 text-center hover:bg-muted/50 transition-colors cursor-default">
            <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center">
              <History className="w-5 h-5 text-primary" />
            </div>
            <div className="space-y-0.5">
              <p className="text-[9px] font-bold text-muted-foreground uppercase">Histórico</p>
              <p className="text-xs font-black text-primary">{data.historico.length} visitas</p>
            </div>
          </Card>
        </div>

        {/* Favorite Services */}
        <div className="space-y-2">
          <div className="flex justify-between items-center">
            <h5 className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">
              Favoritos
            </h5>
            <button className="text-[9px] font-bold text-gold-ink uppercase tracking-tighter">
              Ver todos
            </button>
          </div>
          <div className="space-y-2">
            {data.favoritos.map((fav, i) => (
              <div
                key={i}
                className="flex items-center justify-between p-3 bg-card border border-border rounded-xl hover:border-gold/50 transition-colors group cursor-default"
              >
                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-lg bg-muted flex items-center justify-center">
                    <Scissors className="w-4 h-4 text-muted-foreground group-hover:text-gold-ink transition-colors" />
                  </div>
                  <span className="text-xs font-bold">{fav}</span>
                </div>
                <ChevronRight className="w-4 h-4 text-muted-foreground/30" />
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* App Tab Bar */}
      <div className="h-16 bg-card border-t border-border flex items-center justify-around px-4">
        <div className="p-2 text-gold-ink">
          <Calendar className="w-5 h-5" />
        </div>
        <div className="p-2 text-muted-foreground/40">
          <History className="w-5 h-5" />
        </div>
        <div className="p-2 text-muted-foreground/40">
          <Award className="w-5 h-5" />
        </div>
        <div className="p-2 text-muted-foreground/40">
          <Wallet className="w-5 h-5" />
        </div>
      </div>
    </div>
  );
}
