import { FILTRO_LIBERA_HORARIO } from "@/lib/estados-agendamento";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useAppointmentsRealtime } from "@/hooks/use-appointments-realtime";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useUserContexts } from "@/hooks/use-contexts";
import { formatDateBR, formatMoney, formatTimeBR } from "@/lib/format";
import { AppointmentActions } from "@/components/app/appointment-actions";

export const Route = createFileRoute("/_authenticated/app/")({
  component: AppHome,
});

type Row = {
  id: string;
  starts_at: string;
  price: number;
  status: string;
  service: { name: string } | null;
  professional: { name: string } | null;
  shop: { name: string } | null;
};

function AppHome() {
  const { user } = useAuth();
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      const { data: clients } = await supabase
        .from("clients")
        .select("id")
        .or(`auth_user_id.eq.${user.id},user_id.eq.${user.id}`);
      const ids = ((clients ?? []) as Array<{ id: string }>).map((c) => c.id);
      if (ids.length === 0) {
        if (!cancelled) {
          setRows([]);
          setLoading(false);
        }
        return;
      }
      const { data } = await supabase
        .from("appointments")
        .select(
          "id, starts_at, price, status, service:client_booked_services(name), professional:client_booked_professionals(name), shop:marketplace_shops(name)",
        )
        .in("client_id", ids)
        .gte("starts_at", new Date().toISOString())
        // "Próximos agendamentos" listava também os cancelados: a consulta
        // filtrava só por data. Quem cancelasse continuava vendo o horário na
        // lista como se ainda valesse — e a loja recebia a pessoa que achou que
        // o cancelamento não pegou.
        .not("status", "in", FILTRO_LIBERA_HORARIO)
        .order("starts_at", { ascending: true });
      if (!cancelled) {
        setRows((data ?? []) as unknown as Row[]);
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, tick]);

  // Realtime: refletir mudanças do lock global (qualquer canal) na visão do cliente
  useAppointmentsRealtime({ enabled: !!user }, () => setTick((t) => t + 1));

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Próximos agendamentos</h1>
      {loading ? (
        <div className="flex justify-center p-8">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      ) : rows.length === 0 ? (
        <Card className="p-6 text-center text-sm text-muted-foreground">
          Você não tem agendamentos futuros.
        </Card>
      ) : (
        <div className="grid gap-2">
          {rows.map((r) => (
            <Card key={r.id} className="p-4">
              <div className="font-medium">
                {r.service?.name ?? "Serviço"} · {r.professional?.name ?? ""}
              </div>
              <div className="text-sm text-muted-foreground">{r.shop?.name ?? ""}</div>
              <div className="text-sm mt-1">
                {formatDateBR(r.starts_at)} às {formatTimeBR(r.starts_at)} · {formatMoney(r.price)}
              </div>
              <AppointmentActions appointment={r} onChanged={() => setTick((t) => t + 1)} />
            </Card>
          ))}
        </div>
      )}

      <ConviteParaCriarBarbearia />
    </div>
  );
}

/**
 * Caminho para o painel, para quem tem barbearia e entrou como cliente.
 *
 * O cadastro pelo site cria conta com papéis `user, customer` e leva para cá.
 * Sem este convite, a única saída seria adivinhar a URL — e a pessoa que clicou
 * em "Cadastre sua barbearia" fica olhando a agenda vazia de cliente achando
 * que o produto não faz o que prometeu.
 */
function ConviteParaCriarBarbearia() {
  const { contexts, loading } = useUserContexts();
  if (loading || contexts.some((c) => c.kind === "admin")) return null;
  return (
    <Card className="p-4 flex items-center justify-between gap-4">
      <div className="text-sm">
        <div className="font-medium">Tem uma empresa?</div>
        <div className="text-muted-foreground">
          Crie o painel dela e comece a receber agendamentos.
        </div>
      </div>
      <Button asChild size="sm" variant="outline">
        <Link to="/comecar" data-testid="link-criar-barbearia">
          Criar empresa
        </Link>
      </Button>
    </Card>
  );
}
