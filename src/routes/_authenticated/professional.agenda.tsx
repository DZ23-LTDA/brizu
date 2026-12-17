import { emAberto } from "@/lib/estados-agendamento";
import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { useActiveShop } from "@/hooks/use-active-shop";
import { ContextSwitcher } from "@/components/context-switcher";
import { useAppointmentsRealtime } from "@/hooks/use-appointments-realtime";
import { setAppointmentStatusServer } from "@/lib/financeiro/consumption.functions";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";

export const Route = createFileRoute("/_authenticated/professional/agenda")({
  component: ProAgenda,
});

type Appt = {
  id: string;
  starts_at: string;
  ends_at: string;
  status: string;
  price: number | null;
  notes: string | null;
  client_id: string | null;
  service_id: string | null;
};

const STATUS_LABEL: Record<string, string> = {
  pending: "Pendente",
  confirmed: "Confirmado",
  completed: "Concluído",
  canceled: "Cancelado",
  no_show: "Faltou",
};

function ProAgenda() {
  // loja do contexto de profissional ativo, ou a única possível (nunca a "primeira")
  const {
    shop,
    shopId: lojaResolvida,
    precisaEscolher,
    loading: lojaCarregando,
  } = useActiveShop({ kind: "professional" });
  // terminou sem loja resolvida e sem escolha pendente: não há loja de profissional (não fica
  // "carregando"). Usa a loja RESOLVIDA, não a carregada: logo após uma troca válida o
  // objeto da loja nova ainda não chegou, e isso não é "sem loja".
  const semLoja = !lojaCarregando && !lojaResolvida && !precisaEscolher;
  // loja de onde vieram os dados na tela: na troca A→B os da A não aparecem
  const [lojaDosDados, setLojaDosDados] = useState<string | null>(null);
  const carregado = !!shop?.id && lojaDosDados === shop.id;
  const [appts, setAppts] = useState<Appt[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [profId, setProfId] = useState<string | null>(null);
  const [completingId, setCompletingId] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  // loja cuja última carga falhou: mostra o erro com "Tentar de novo" em vez de ficar presa
  // em "Carregando…" ou mostrar "Sem atendimentos" quando a consulta nem respondeu
  const [lojaComFalha, setLojaComFalha] = useState<string | null>(null);
  const falhou = !!shop?.id && lojaComFalha === shop.id;
  // troca de loja: a carga nova começa já neste render (nenhum quadro com dado da carga
  // anterior antes de o efeito rodar)
  const [lojaDaTela, setLojaDaTela] = useState<string | null>(shop?.id ?? null);
  if ((shop?.id ?? null) !== lojaDaTela) {
    setLojaDaTela(shop?.id ?? null);
    setLoading(true);
    setLojaComFalha(null);
  }
  const statusFn = useServerFn(setAppointmentStatusServer);

  useEffect(() => {
    if (!shop?.id) return;
    const loja = shop.id;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setLojaComFalha(null);
      try {
        const { data: pros, error: erroPros } = await supabase.rpc("my_professional_records");
        if (erroPros) throw erroPros;
        const prof = (pros ?? []).find((p: { shop_id: string }) => p.shop_id === loja) ?? null;
        const pid = (prof as { id?: string } | null)?.id ?? null;
        if (!cancelled) setProfId(pid);
        if (!pid) {
          if (!cancelled) {
            setAppts([]);
            setLojaDosDados(loja);
            setLoading(false);
          }
          return;
        }

        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const end = new Date(today);
        end.setDate(end.getDate() + 14);

        const { data, error: erroAgenda } = await supabase
          .from("appointments")
          .select("id,starts_at,ends_at,status,price,notes,client_id,service_id")
          .eq("professional_id", pid)
          .gte("starts_at", today.toISOString())
          .lt("starts_at", end.toISOString())
          .order("starts_at", { ascending: true });
        if (erroAgenda) throw erroAgenda;

        const list = (data as Appt[]) ?? [];
        const clientIds = Array.from(new Set(list.map((a) => a.client_id).filter(Boolean)));
        const serviceIds = Array.from(new Set(list.map((a) => a.service_id).filter(Boolean)));
        const nameMap: Record<string, string> = {};
        // Nomes são complemento: os agendamentos já chegaram. Se a busca de nomes falhar,
        // a agenda aparece com "Cliente"/"Serviço" (e segue concluível) em vez de sumir.
        if (clientIds.length) {
          // O profissional não tem (nem deve ter) acesso à tabela `clients` — ela
          // guarda PII (telefone, e-mail, notas, stripe_id) restrita à equipe.
          // A agenda só precisa do NOME; vem por uma RPC de projeção que devolve
          // id+name apenas dos clientes dos agendamentos do próprio profissional.
          try {
            const { data: cs, error: erroNomes } = await supabase.rpc(
              "client_names_for_my_appointments",
              { _client_ids: clientIds as string[] },
            );
            if (erroNomes) throw erroNomes;
            for (const c of (cs as Array<{ id: string; name: string }>) ?? []) {
              nameMap[`c:${c.id}`] = c.name;
            }
          } catch (e) {
            logger.warn(
              "Agenda do profissional: nomes dos clientes indisponíveis",
              resumoDoErro(e),
            );
          }
        }
        if (serviceIds.length) {
          try {
            const { data: ss, error: erroServicos } = await supabase
              .from("services")
              .select("id,name")
              .in("id", serviceIds as string[]);
            if (erroServicos) throw erroServicos;
            for (const s of (ss as Array<{ id: string; name: string }>) ?? []) {
              nameMap[`s:${s.id}`] = s.name;
            }
          } catch (e) {
            logger.warn(
              "Agenda do profissional: nomes dos serviços indisponíveis",
              resumoDoErro(e),
            );
          }
        }
        if (cancelled) return;
        setAppts(list);
        setNames(nameMap);
        setLojaDosDados(loja);
        setLoading(false);
      } catch (e) {
        if (cancelled) return;
        logger.error("Agenda do profissional: falha ao carregar", resumoDoErro(e));
        setLojaComFalha(loja);
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [shop?.id, tick]);

  useAppointmentsRealtime({ shopId: shop?.id ?? null, professionalId: profId }, () =>
    setTick((t) => t + 1),
  );

  async function completeAppointment(appointmentId: string) {
    // só conclui atendimento da lista da loja em vigor
    if (!shop?.id || !carregado || falhou || completingId) return;
    setCompletingId(appointmentId);
    try {
      const result = await statusFn({
        data: { shopId: shop.id, appointmentId, status: "completed" },
      });
      if (!result.ok) {
        const message =
          result.code === "INSUFFICIENT_STOCK"
            ? "Estoque insuficiente. Avise a gerência antes de concluir o atendimento."
            : result.code === "LEGACY_COMPLETED"
              ? "Este atendimento antigo já estava concluído."
              : result.code === "INVALID_STATE"
                ? "Este atendimento não pode ser concluído no estado atual."
                : "Atendimento não encontrado ou sem acesso.";
        toast.error(message);
        setTick((t) => t + 1);
        return;
      }
      toast.success(
        result.idempotentHit
          ? "Atendimento já estava concluído."
          : `Atendimento concluído com ${result.consumptionsCreated} baixa(s) de insumo.`,
      );
      setTick((t) => t + 1);
    } catch {
      toast.error("Não foi possível concluir o atendimento. Tente novamente.");
      setTick((t) => t + 1);
    } finally {
      setCompletingId(null);
    }
  }

  const grouped: Record<string, Appt[]> = {};
  for (const a of appts) {
    const k = format(new Date(a.starts_at), "yyyy-MM-dd");
    (grouped[k] ??= []).push(a);
  }

  return (
    <div className="space-y-6">
      {precisaEscolher && (
        // você atende em mais de uma loja e nenhuma está escolhida: a tela não adivinha
        <Card className="flex flex-wrap items-center gap-3 p-4 text-sm">
          <span role="status">Você atende em mais de uma loja. Escolha a loja para continuar:</span>
          <ContextSwitcher compact />
        </Card>
      )}
      {semLoja && (
        <Card role="status" className="p-4 text-sm">
          Nenhuma loja encontrada para o seu perfil de profissional.
        </Card>
      )}
      <div>
        <h1 className="text-2xl font-bold">Minha agenda</h1>
        <p className="text-sm text-muted-foreground">Próximos 14 dias</p>
      </div>

      {precisaEscolher || semLoja ? null : falhou ? (
        <Card role="alert" className="flex flex-wrap items-center gap-3 p-6 text-sm">
          <span>Não foi possível carregar a sua agenda. Confira a conexão.</span>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              // o alerta (e o botão) somem já: duplo clique não dispara duas cargas
              setLojaComFalha(null);
              setLoading(true);
              setTick((t) => t + 1);
            }}
          >
            Tentar de novo
          </Button>
        </Card>
      ) : loading || !carregado ? (
        <Card className="p-6 text-sm text-muted-foreground">Carregando…</Card>
      ) : appts.length === 0 ? (
        <Card className="p-6 text-sm text-muted-foreground">Sem atendimentos agendados.</Card>
      ) : (
        <div className="space-y-4">
          {Object.entries(grouped).map(([day, list]) => (
            <Card key={day} className="p-0 overflow-hidden">
              <div className="px-5 py-2 border-b bg-muted/30 text-sm font-medium capitalize">
                {format(new Date(`${day}T12:00:00`), "EEEE, dd 'de' MMMM", { locale: ptBR })}
              </div>
              <ul className="divide-y">
                {list.map((a) => (
                  <li key={a.id} className="px-5 py-3 flex items-center justify-between">
                    <div className="text-sm">
                      <div className="font-medium">
                        {format(new Date(a.starts_at), "HH:mm")} às{" "}
                        {format(new Date(a.ends_at), "HH:mm")}
                      </div>
                      <div className="text-muted-foreground">
                        {a.client_id ? (names[`c:${a.client_id}`] ?? "Cliente") : "—"}
                        {a.service_id ? ` • ${names[`s:${a.service_id}`] ?? "Serviço"}` : ""}
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      {a.price != null && (
                        <span className="text-sm">
                          {Number(a.price).toLocaleString("pt-BR", {
                            style: "currency",
                            currency: "BRL",
                          })}
                        </span>
                      )}
                      {emAberto(a.status) && (
                        <Button
                          size="sm"
                          onClick={() => void completeAppointment(a.id)}
                          disabled={completingId !== null}
                          aria-label={`Concluir atendimento das ${format(new Date(a.starts_at), "HH:mm")}`}
                        >
                          {completingId === a.id ? "Concluindo…" : "Concluir"}
                        </Button>
                      )}
                      <Badge variant="secondary">{STATUS_LABEL[a.status] ?? a.status}</Badge>
                    </div>
                  </li>
                ))}
              </ul>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
