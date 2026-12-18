import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Loader2, RotateCcw } from "lucide-react";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Card } from "@/components/ui/card";
import { formatDateBR, formatMoney, formatTimeBR } from "@/lib/comum/format";
import {
  filtroDeAgendamentosDoUsuario,
  idsDeClienteDoUsuario,
} from "@/lib/cliente/ids-de-cliente-do-usuario";
import { nomesDasLojas } from "@/lib/cliente/nomes-das-lojas";
import { slugsParaAgendar } from "@/lib/cliente/slugs-para-agendar";
import { linkDeAgendarDeNovo } from "@/lib/link-de-agendamento";
import type { StatusAgendamento } from "@/lib/estados-agendamento";
import { FalhaAoCarregar, SemNomeDaLoja } from "@/components/app/avisos-de-leitura";

// o banco guarda o estado em inglês; o cliente lê (e ouve) em português
const ROTULO_STATUS: Record<StatusAgendamento, string> = {
  pending: "Aguardando confirmação",
  confirmed: "Confirmado",
  completed: "Concluído",
  canceled: "Cancelado",
  no_show: "Não compareceu",
};

export const Route = createFileRoute("/_authenticated/app/historico")({
  component: History,
});

type Row = {
  id: string;
  service_id: string | null;
  professional_id: string | null;
  starts_at: string;
  price: number;
  status: string;
  shop_id: string;
  service: { name: string } | null;
  professional: { name: string } | null;
  shop: { name: string } | null;
  /** link "Agendar de novo"; null quando a loja não está recebendo pela vitrine */
  deNovo: string | null;
};
type LinhaDoBanco = Omit<Row, "shop" | "deNovo">;

/** "Agendar de novo: Corte com Mateo". */
function rotuloDeNovo(r: Row): string {
  const oQue = [r.service?.name, r.professional?.name && `com ${r.professional.name}`]
    .filter(Boolean)
    .join(" ");
  return oQue ? `Agendar de novo: ${oQue}` : "Agendar de novo";
}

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
            "id, starts_at, price, status, shop_id, service_id, professional_id, service:client_booked_services(name), professional:client_booked_professionals(name)",
          )
          .or(filtroDeAgendamentosDoUsuario(user.id, ids))
          .lt("starts_at", new Date().toISOString())
          .order("starts_at", { ascending: false })
          .limit(50);
        if (error) return falhou();
        const linhas = (data ?? []) as unknown as LinhaDoBanco[];
        // nome da loja à parte (nomesDasLojas: view client_booked_shops, também
        // loja fora da vitrine); falha só no nome vira aviso discreto
        const lojas = linhas.map((l) => l.shop_id);
        const [{ nomes, falhou: falhouNomes }, slugs] = await Promise.all([
          nomesDasLojas(lojas),
          // só lê o endereço das lojas que podem ganhar o botão
          slugsParaAgendar(
            linhas.filter((l) => l.service_id && l.professional_id).map((l) => l.shop_id),
          ),
        ]);
        if (!cancelled) {
          setSemNomeDaLoja(falhouNomes);
          setRows(
            linhas.map((l) => ({
              ...l,
              shop: nomes.has(l.shop_id) ? { name: nomes.get(l.shop_id)! } : null,
              deNovo: linkDeAgendarDeNovo({
                origem: "",
                slug: slugs.get(l.shop_id),
                servicoId: l.service_id,
                profissionalId: l.professional_id,
              }),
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
                · {ROTULO_STATUS[r.status as StatusAgendamento] ?? r.status}
              </div>
              {r.deNovo && (
                // <a>, e não Link: o /agendar abre do zero, como no link das mensagens
                <a
                  href={r.deNovo}
                  className="mt-2 inline-flex max-w-full items-center gap-1 rounded-md border border-border px-3 py-1.5 any-pointer-coarse:min-h-11 text-sm font-medium hover:bg-muted"
                >
                  <RotateCcw className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 break-words">{rotuloDeNovo(r)}</span>
                </a>
              )}
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
