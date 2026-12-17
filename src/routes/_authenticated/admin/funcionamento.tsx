import { createFileRoute } from "@tanstack/react-router";
import { SimpleCrud } from "@/components/admin/simple-crud";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { ReactNode } from "react";
import { Clock, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { useActiveShop } from "@/hooks/use-active-shop";
import { FeriadosDaLoja } from "@/components/admin/feriados-da-loja";
import { FeriadosRegionaisDaLoja } from "@/components/admin/feriados-regionais-da-loja";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

/** "09:00:00" (formato do Postgres) vira "09:00" na tela. */
function hhmm(v: unknown): string {
  const t = String(v ?? "").trim();
  if (!t) return "—";
  const m = /^(\d{1,2}):(\d{2})/.exec(t);
  return m ? `${m[1].padStart(2, "0")}:${m[2]}` : t;
}

export const Route = createFileRoute("/_authenticated/admin/funcionamento")({
  component: FuncionamentoPage,
});

function FuncionamentoPage() {
  const { shop } = useActiveShop({ kind: "admin" });

  async function handleCopySchedule() {
    if (!shop?.id) return;

    // Pegar o primeiro dia configurado (geralmente Segunda=1 ou Domingo=0)
    const { data: source } = await supabase
      .from("business_hours")
      .select("*")
      .eq("shop_id", shop.id)
      .limit(1)
      .single();

    if (!source) {
      toast.error("Configure ao menos um dia antes de copiar.");
      return;
    }

    const days = [0, 1, 2, 3, 4, 5, 6];
    const updates = days
      .filter((d) => d !== source.weekday)
      .map((d) => ({
        shop_id: shop.id,
        weekday: d,
        opens_at: source.opens_at,
        closes_at: source.closes_at,
        break_start: source.break_start,
        break_end: source.break_end,
        closed: source.closed,
      }));

    const { error } = await supabase
      .from("business_hours")
      .upsert(updates, { onConflict: "shop_id,weekday" });

    if (error) toast.error(mensagemDeErroParaTela(error));
    else {
      toast.success("Horários copiados para todos os dias!");
      window.location.reload(); // Simples refresh para atualizar o SimpleCrud
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap justify-between items-start gap-3">
        <div className="min-w-0 flex-1 basis-full md:basis-0">
          <SimpleCrud
            title="Horário de funcionamento"
            description="Defina horários de abertura, fechamento e intervalo por dia da semana."
            table="business_hours"
            orderBy={{ column: "weekday", ascending: true }}
            fields={[
              {
                name: "weekday",
                label: "Dia da Semana",
                type: "select",
                required: true,
                options: [
                  { value: "0", label: "0 - Domingo" },
                  { value: "1", label: "1 - Segunda-feira" },
                  { value: "2", label: "2 - Terça-feira" },
                  { value: "3", label: "3 - Quarta-feira" },
                  { value: "4", label: "4 - Quinta-feira" },
                  { value: "5", label: "5 - Sexta-feira" },
                  { value: "6", label: "6 - Sábado" },
                ],
              },
              { name: "opens_at", label: "Abertura", type: "text", placeholder: "09:00" },
              { name: "closes_at", label: "Fechamento", type: "text", placeholder: "19:00" },
              {
                name: "break_start",
                label: "Início Intervalo",
                type: "text",
                placeholder: "12:00",
              },
              { name: "break_end", label: "Fim Intervalo", type: "text", placeholder: "13:00" },
              { name: "closed", label: "Loja Fechada?", type: "boolean" },
            ]}
            columns={[
              {
                key: "weekday",
                label: "Dia",
                render: (v: unknown): ReactNode => {
                  const days = [
                    "Domingo",
                    "Segunda",
                    "Terça",
                    "Quarta",
                    "Quinta",
                    "Sexta",
                    "Sábado",
                  ];
                  return (
                    <div className="flex items-center gap-2">
                      <Clock className="h-3 w-3 text-muted-foreground" />
                      <span className="font-medium">{days[Number(v)] || String(v)}</span>
                    </div>
                  );
                },
              },
              {
                key: "hours",
                label: "Horário",
                render: (_, row): ReactNode =>
                  row.closed ? (
                    <span className="text-muted-foreground italic">Fechado</span>
                  ) : (
                    <Badge variant="outline" className="font-mono">
                      {hhmm(row.opens_at)} às {hhmm(row.closes_at)}
                    </Badge>
                  ),
              },
              {
                key: "break",
                label: "Intervalo",
                render: (_, row): ReactNode =>
                  !row.closed && row.break_start && row.break_end ? (
                    <span className="text-xs text-muted-foreground">
                      {hhmm(row.break_start)} - {hhmm(row.break_end)}
                    </span>
                  ) : (
                    "—"
                  ),
              },
              {
                key: "closed",
                label: "Status",
                render: (v: unknown): ReactNode =>
                  v ? (
                    <Badge variant="destructive" className="text-xs">
                      Fechado
                    </Badge>
                  ) : (
                    <Badge variant="default" className="bg-status-sucesso text-white text-xs">
                      Aberto
                    </Badge>
                  ),
              },
            ]}
          />
        </div>
        <Button variant="outline" size="sm" className="mt-2" onClick={handleCopySchedule}>
          <Copy className="h-3 w-3 mr-2" /> Copiar p/ todos os dias
        </Button>
      </div>

      {shop?.id && <FeriadosDaLoja shopId={shop.id} />}
      {shop?.id && <FeriadosRegionaisDaLoja shopId={shop.id} />}

      <Card className="p-4 bg-muted/30 border-dashed text-xs text-muted-foreground">
        <p>
          <strong>Dica:</strong> Para fechar só um profissional ou parte do dia, utilize a seção de
          <a href="/admin/configuracoes" className="text-primary underline mx-1">
            Bloqueios de Agenda
          </a>
          . O sistema Sofia IA respeita automaticamente estes horários para agendamentos
          automáticos.
        </p>
      </Card>
    </div>
  );
}
