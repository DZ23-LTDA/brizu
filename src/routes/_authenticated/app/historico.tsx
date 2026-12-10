import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Card } from "@/components/ui/card";
import { formatDateBR, formatMoney, formatTimeBR } from "@/lib/format";
import {
  filtroDeAgendamentosDoUsuario,
  idsDeClienteDoUsuario,
} from "@/lib/cliente/ids-de-cliente-do-usuario";
import { nomesDasLojas } from "@/lib/cliente/nomes-das-lojas";
import { FalhaAoCarregar, SemNomeDaLoja } from "@/components/app/avisos-de-leitura";

export const Route = createFileRoute("/_authenticated/app/historico")({
  component: History,
});

type Row = {
  id: string;
  starts_at: string;
  price: number;
  status: string;
  shop_id: string;
  service: { name: string } | null;
  professional: { name: string } | null;
  shop: { name: string } | null;
};
type LinhaDoBanco = Omit<Row, "shop">;

function History() {
  const { user } = useAuth();
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [erro, setErro] = useState(false);
  const [tentativa, setTentativa] = useState(0);
  const [semNomeDaLoja, setSemNomeDaLoja] = useState(false);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setErro(false);
      setSemNomeDaLoja(false);
      // Falha de leitura vira aviso, nunca "Sem histórico ainda".
      const falhou = () => {
        if (!cancelled) {
          setRows([]);
          setErro(true);
          setLoading(false);
        }
      };
      try {
        const { ids, erro: erroClientes } = await idsDeClienteDoUsuario(user.id);
        if (erroClientes) return falhou();
        // fichas do usuário E agendamentos feitos logado em ficha que não é
        // dele (agendado_por): sem ficha própria ainda pode haver histórico.
        // Id inválido lança e cai no catch (aviso de falha, nunca sem escopo)
        const { data, error } = await supabase
          .from("appointments")
          .select(
            "id, starts_at, price, status, shop_id, service:client_booked_services(name), professional:client_booked_professionals(name)",
          )
          .or(filtroDeAgendamentosDoUsuario(user.id, ids))
          .lt("starts_at", new Date().toISOString())
          .order("starts_at", { ascending: false })
          .limit(50);
        if (error) return falhou();
        const linhas = (data ?? []) as unknown as LinhaDoBanco[];
        // nome da loja à parte (nomesDasLojas: view client_booked_shops, também
        // loja fora da vitrine); falha só no nome vira aviso discreto
        const { nomes, falhou: falhouNomes } = await nomesDasLojas(linhas.map((l) => l.shop_id));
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
      } catch {
        // rejeição (rede, cancelamento): mesmo aviso, com tentar de novo
        falhou();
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
        <FalhaAoCarregar oQue="seu histórico" onTentar={() => setTentativa((t) => t + 1)} />
      ) : rows.length === 0 ? (
        <Card className="p-6 text-center text-sm text-muted-foreground">Sem histórico ainda.</Card>
      ) : (
        <div className="grid gap-2">
          {semNomeDaLoja && <SemNomeDaLoja onTentar={() => setTentativa((t) => t + 1)} />}
          {rows.map((r) => (
            <Card key={r.id} className="p-4">
              <div className="font-medium">
                {r.service?.name ?? "Serviço"} · {r.professional?.name ?? ""}
              </div>
              {r.shop && <div className="text-sm text-muted-foreground">{r.shop.name}</div>}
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
