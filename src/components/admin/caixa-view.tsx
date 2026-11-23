import { formatMoney } from "@/lib/format";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Plus, ArrowUpCircle, ArrowDownCircle, Unlock, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";

type Session = {
  id: string;
  status: string;
  opened_at: string;
  closed_at: string | null;
  opening_amount_cents: number;
  closing_amount_cents: number | null;
  expected_amount_cents: number | null;
  difference_cents: number | null;
  notes: string | null;
};

type Movement = {
  id: string;
  session_id: string;
  kind: "sangria" | "suprimento";
  amount_cents: number;
  reason: string | null;
  created_at: string;
};

export function CaixaView({
  sessions,
  movements,
  demo = false,
}: {
  sessions: Session[];
  movements: Record<string, Movement[]>;
  demo?: boolean;
}) {
  const openSession = sessions.find((s) => s.status === "open");

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 className="text-xl md:text-2xl font-bold">Sessões de caixa</h3>
          <p className="text-sm text-muted-foreground">
            Abertura, sangrias, suprimentos e fechamento do caixa.
          </p>
        </div>

        {!openSession && (
          <Button disabled={demo}>
            <Unlock className="h-4 w-4 mr-2" />
            Abrir caixa
          </Button>
        )}
      </div>

      <div className="space-y-4">
        {sessions.map((s) => {
          const ms = movements[s.id] ?? [];
          const suprimentos = ms
            .filter((m) => m.kind === "suprimento")
            .reduce((a, b) => a + b.amount_cents, 0);
          const sangrias = ms
            .filter((m) => m.kind === "sangria")
            .reduce((a, b) => a + b.amount_cents, 0);
          const saldoEstimado = s.opening_amount_cents + suprimentos - sangrias;

          return (
            <Card key={s.id} className="p-4 space-y-3 bg-card border-border shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Badge
                    variant={s.status === "open" ? "default" : "secondary"}
                    className={s.status === "open" ? "bg-primary text-primary-foreground" : ""}
                  >
                    {s.status === "open" ? "Aberta" : "Fechada"}
                  </Badge>
                  <span className="text-sm text-muted-foreground">
                    {new Date(s.opened_at).toLocaleString("pt-BR")}
                    {s.closed_at ? ` → ${new Date(s.closed_at).toLocaleString("pt-BR")}` : ""}
                  </span>
                </div>
                {s.status === "open" && (
                  <div className="flex gap-2">
                    <Button size="sm" variant="outline" disabled={demo}>
                      <Plus className="h-4 w-4 mr-1" />
                      Movimentação
                    </Button>
                    <Button
                      size="sm"
                      disabled={demo}
                      className="bg-primary text-primary-foreground"
                    >
                      <Lock className="h-4 w-4 mr-1" />
                      Fechar caixa
                    </Button>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-sm">
                <Metric label="Abertura" value={s.opening_amount_cents} />
                <Metric label="Suprimentos" value={suprimentos} positive />
                <Metric label="Sangrias" value={-sangrias} />
                <Metric label="Saldo estimado" value={saldoEstimado} bold />
                {s.status === "closed" && (
                  <Metric label="Diferença" value={s.difference_cents ?? 0} bold />
                )}
              </div>

              {ms.length > 0 && (
                <div className="border-t border-border pt-2 space-y-1">
                  <div className="text-xs font-medium text-muted-foreground mb-1">
                    Movimentações
                  </div>
                  {ms.map((m) => (
                    <div key={m.id} className="flex items-center justify-between text-sm py-1">
                      <div className="flex items-center gap-2 min-w-0">
                        {m.kind === "suprimento" ? (
                          <ArrowUpCircle className="h-4 w-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
                        ) : (
                          <ArrowDownCircle className="h-4 w-4 text-destructive shrink-0" />
                        )}
                        <span className="capitalize">{m.kind}</span>
                        {m.reason && (
                          <span className="text-muted-foreground truncate">· {m.reason}</span>
                        )}
                      </div>
                      <span
                        className={
                          m.kind === "suprimento"
                            ? "text-emerald-700 dark:text-emerald-400 font-medium"
                            : "text-destructive font-medium"
                        }
                      >
                        {m.kind === "suprimento" ? "+" : "−"}
                        {formatMoney(m.amount_cents / 100)}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {s.notes && (
                <p className="text-xs text-muted-foreground border-t border-border pt-2">
                  {s.notes}
                </p>
              )}
            </Card>
          );
        })}
      </div>
    </div>
  );
}

function Metric({
  label,
  value,
  bold,
  positive,
}: {
  label: string;
  value: number;
  bold?: boolean;
  positive?: boolean;
}) {
  const color =
    value < 0
      ? "text-destructive"
      : positive
        ? "text-emerald-700 dark:text-emerald-400"
        : "text-foreground";
  return (
    <div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`${bold ? "font-semibold text-base" : ""} ${color}`}>
        {formatMoney(value / 100)}
      </div>
    </div>
  );
}
