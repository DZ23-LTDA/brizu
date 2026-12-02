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
import { idsDeClienteDoUsuario } from "@/lib/cliente/ids-de-cliente-do-usuario";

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
  shop_id: string;
  shop: { name: string } | null;
};

type LinhaDoBanco = Omit<Row, "shop">;

function AppHome() {
  const { user } = useAuth();
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [erro, setErro] = useState(false);
  const [semNomeDaLoja, setSemNomeDaLoja] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setErro(false);
      setSemNomeDaLoja(false);
      // Falha de leitura vira aviso, nunca "Você não tem agendamentos futuros":
      // a lista vazia faria o cliente achar que o horário dele sumiu.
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
      // A loja vem numa segunda consulta: appointments não tem chave estrangeira
      // para a view marketplace_shops, e o embed dela recusava a consulta toda
      // (PGRST200), deixando a lista sempre vazia.
      const { data, error } = await supabase
        .from("appointments")
        .select(
          "id, starts_at, price, status, shop_id, service:client_booked_services(name), professional:client_booked_professionals(name)",
        )
        .in("client_id", ids)
        .gte("starts_at", new Date().toISOString())
        // "Próximos agendamentos" listava também os cancelados: a consulta
        // filtrava só por data. Quem cancelasse continuava vendo o horário na
        // lista como se ainda valesse — e a loja recebia a pessoa que achou que
        // o cancelamento não pegou.
        .not("status", "in", FILTRO_LIBERA_HORARIO)
        .order("starts_at", { ascending: true });
      if (error) return falhou();
      const linhas = (data ?? []) as unknown as LinhaDoBanco[];
      const idsLojas = [...new Set(linhas.map((l) => l.shop_id))];
      const nomes = new Map<string, string>();
      let falhouNomes = false;
      if (idsLojas.length > 0) {
        // Nome da loja é só rótulo: se esta leitura falhar, a lista aparece sem
        // ele e um aviso discreto oferece tentar de novo. A view marketplace_shops
        // só mostra loja visível, ativa e pronta para agendar: loja que saiu do
        // filtro volta sem erro e sem linha, e isso também conta como falha
        // (senão o agendamento apareceria sem loja e sem aviso).
        const { data: lojas, error: erroLojas } = await supabase
          .from("marketplace_shops")
          .select("id, name")
          .in("id", idsLojas);
        for (const l of (lojas ?? []) as Array<{ id: string; name: string }>)
          nomes.set(l.id, l.name);
        falhouNomes = !!erroLojas || idsLojas.some((id) => !nomes.has(id));
      }
      if (!cancelled) {
        setSemNomeDaLoja(falhouNomes);
        setRows(
          linhas.map((l) => ({
            ...l,
            shop: nomes.has(l.shop_id) ? { name: nomes.get(l.shop_id)! } : null,
          })),
        );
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
      ) : erro ? (
        <Card className="p-6 text-center text-sm" role="alert">
          Não foi possível carregar seus agendamentos agora.{" "}
          <Button
            variant="link"
            className="h-auto p-0 any-pointer-coarse:min-h-11"
            onClick={() => setTick((t) => t + 1)}
          >
            Tentar de novo
          </Button>
        </Card>
      ) : rows.length === 0 ? (
        <Card className="p-6 text-center text-sm text-muted-foreground">
          Você não tem agendamentos futuros.
        </Card>
      ) : (
        <div className="grid gap-2">
          {semNomeDaLoja && (
            <p className="text-sm text-muted-foreground" role="status">
              O nome da loja não carregou agora.{" "}
              <Button
                variant="link"
                className="h-auto p-0 any-pointer-coarse:min-h-11"
                onClick={() => setTick((t) => t + 1)}
              >
                Tentar de novo
              </Button>
            </p>
          )}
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
