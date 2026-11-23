import { formatMoney } from "@/lib/format";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { CheckCheck, Percent } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

type Commission = {
  id: string;
  amount: number;
  status: string;
  paid_at: string | null;
  created_at: string;
};

type Group = {
  professionalId: string | null;
  name: string;
  pending: Commission[];
  paid: Commission[];
  totalPending: number;
  totalPaid: number;
};

export function ComissoesView({ groups, demo = false }: { groups: Group[]; demo?: boolean }) {
  const totalPendingAll = groups.reduce((a, g) => a + g.totalPending, 0);

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-xl md:text-2xl font-bold">Comissões</h3>
        <p className="text-sm text-muted-foreground">
          Comissões agrupadas por profissional. Total pendente:{" "}
          <span className="font-semibold text-foreground">{formatMoney(totalPendingAll)}</span>
        </p>
      </div>

      <div className="space-y-4">
        {groups.map((g) => {
          const key = g.professionalId ?? "_null";
          return (
            <Card key={key} className="p-4 space-y-3 bg-card border-border shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <div className="h-8 w-8 rounded-full bg-primary/10 flex items-center justify-center">
                    <Percent className="h-4 w-4 text-primary" />
                  </div>
                  <span className="font-bold text-base">{g.name}</span>
                  <Badge
                    variant="secondary"
                    className="bg-secondary text-secondary-foreground font-medium"
                  >
                    {g.pending.length} pendente(s)
                  </Badge>
                </div>
                <div className="flex items-center gap-4">
                  <div className="text-sm text-right">
                    <div className="text-muted-foreground text-[10px] uppercase font-bold tracking-wider">
                      Pendente
                    </div>
                    <div className="font-black text-lg text-primary">
                      {formatMoney(g.totalPending)}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    disabled={demo || g.pending.length === 0}
                    className="bg-primary text-primary-foreground font-bold"
                  >
                    <CheckCheck className="h-4 w-4 mr-1.5" />
                    Pagar tudo
                  </Button>
                </div>
              </div>

              <Tabs defaultValue="pending" className="w-full">
                <TabsList className="grid w-full grid-cols-2 bg-muted/50 p-1">
                  <TabsTrigger
                    value="pending"
                    className="text-xs font-bold uppercase tracking-widest"
                  >
                    Pendentes ({g.pending.length})
                  </TabsTrigger>
                  <TabsTrigger value="paid" className="text-xs font-bold uppercase tracking-widest">
                    Pagas ({g.paid.length})
                  </TabsTrigger>
                </TabsList>
                <TabsContent value="pending" className="space-y-1 mt-3">
                  {g.pending.length === 0 ? (
                    <p className="text-sm text-muted-foreground py-4 text-center">
                      Sem pendências.
                    </p>
                  ) : (
                    g.pending.map((c) => (
                      <div
                        key={c.id}
                        className="flex items-center justify-between text-sm py-2 border-b border-border/50 last:border-0"
                      >
                        <span className="text-muted-foreground font-medium">
                          {new Date(c.created_at).toLocaleDateString("pt-BR")}
                        </span>
                        <div className="flex items-center gap-3">
                          <span className="font-bold text-foreground">
                            {formatMoney(Number(c.amount))}
                          </span>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={demo}
                            className="h-8 text-[10px] uppercase font-bold tracking-widest hover:bg-primary/5"
                          >
                            Pagar
                          </Button>
                        </div>
                      </div>
                    ))
                  )}
                </TabsContent>
                <TabsContent value="paid" className="space-y-1 mt-3">
                  {g.paid.length === 0 ? (
                    <p className="text-sm text-muted-foreground py-4 text-center">Nenhuma paga.</p>
                  ) : (
                    g.paid.slice(0, 5).map((c) => (
                      <div
                        key={c.id}
                        className="flex items-center justify-between text-sm py-2 border-b border-border/50 last:border-0"
                      >
                        <span className="text-muted-foreground font-medium">
                          {c.paid_at ? new Date(c.paid_at).toLocaleDateString("pt-BR") : "—"}
                        </span>
                        <span className="font-bold text-emerald-600 dark:text-emerald-400">
                          {formatMoney(Number(c.amount))}
                        </span>
                      </div>
                    ))
                  )}
                </TabsContent>
              </Tabs>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
