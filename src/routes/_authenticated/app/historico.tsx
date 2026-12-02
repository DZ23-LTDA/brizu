import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { formatDateBR, formatMoney, formatTimeBR } from "@/lib/format";
import { idsDeClienteDoUsuario } from "@/lib/cliente/ids-de-cliente-do-usuario";

export const Route = createFileRoute("/_authenticated/app/historico")({
  component: History,
});

type Row = {
  id: string;
  starts_at: string;
  price: number;
  status: string;
  service: { name: string } | null;
  professional: { name: string } | null;
};

function History() {
  const { user } = useAuth();
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [erro, setErro] = useState(false);
  const [tentativa, setTentativa] = useState(0);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setErro(false);
      // Falha de leitura vira aviso, nunca "Sem histórico ainda".
      const falhou = () => {
        if (!cancelled) {
          setRows([]);
          setErro(true);
          setLoading(false);
        }
      };
      const { ids, erro: erroClientes } = await idsDeClienteDoUsuario(user.id);
      if (erroClientes) return falhou();
      if (ids.length === 0) {
        if (!cancelled) {
          setRows([]);
          setLoading(false);
        }
        return;
      }
      const { data, error } = await supabase
        .from("appointments")
        .select(
          "id, starts_at, price, status, service:client_booked_services(name), professional:client_booked_professionals(name)",
        )
        .in("client_id", ids)
        .lt("starts_at", new Date().toISOString())
        .order("starts_at", { ascending: false })
        .limit(50);
      if (error) return falhou();
      if (!cancelled) {
        setRows((data ?? []) as unknown as Row[]);
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, tentativa]);

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Histórico</h1>
      {loading ? (
        <div className="flex justify-center p-8">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      ) : erro ? (
        <Card className="p-6 text-center text-sm" role="alert">
          Não foi possível carregar seu histórico agora.{" "}
          <Button
            variant="link"
            className="h-auto p-0 any-pointer-coarse:min-h-11"
            onClick={() => setTentativa((t) => t + 1)}
          >
            Tentar de novo
          </Button>
        </Card>
      ) : rows.length === 0 ? (
        <Card className="p-6 text-center text-sm text-muted-foreground">Sem histórico ainda.</Card>
      ) : (
        <div className="grid gap-2">
          {rows.map((r) => (
            <Card key={r.id} className="p-4">
              <div className="font-medium">
                {r.service?.name ?? "Serviço"} · {r.professional?.name ?? ""}
              </div>
              <div className="text-sm text-muted-foreground">
                {formatDateBR(r.starts_at)} às {formatTimeBR(r.starts_at)} · {formatMoney(r.price)}{" "}
                · {r.status}
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
