import { emAberto, encerrado } from "@/lib/estados-agendamento";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import {
  CalendarDays,
  Clock,
  CheckCircle2,
  CalendarPlus,
  UserCheck,
  XCircle,
  AlertTriangle,
  RefreshCcw,
  Scissors,
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useActiveShop } from "@/hooks/use-active-shop";
import { useDadosDaLoja } from "@/hooks/use-dados-da-loja";
import { supabase } from "@/integrations/supabase/client";
import { formatTimeBR, formatMoney } from "@/lib/format";
import { getStatusDef, toUiStatus } from "@/lib/appointment-status";
import type { AppointmentStatus } from "@/integrations/supabase/types-helpers";
import { cn } from "@/lib/utils";
import { hojeNaLoja, instanteNaLoja, rotuloDia, somarDias } from "@/lib/shop-clock";
import { toast } from "sonner";
import { Skeleton } from "@/components/ui/skeleton";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { setAppointmentStatusServer } from "@/lib/consumption.functions";
import { checkInPelaEquipe } from "@/lib/agenda-v2.functions";
import {
  MENSAGEM_FALTA_SEM_CONFIRMACAO,
  marcarFalta,
  mensagemDaFaltaRegistrada,
} from "@/lib/marcar-falta";
import {
  MENSAGEM_CLIENTE_JA_CHEGOU,
  MENSAGEM_LOJA_SOMENTE_LEITURA,
} from "@/lib/loja-somente-leitura";
import { MENSAGEM_SESSAO_EXPIRADA } from "@/lib/agenda-acoes";
import { ConfirmarFalta, type AlvoDaFalta } from "@/components/agenda/confirmar-falta";
import { FaltasSemRegistro } from "@/components/agenda/faltas-sem-registro";

export const Route = createFileRoute("/_authenticated/admin/hoje")({
  component: TodayOperationalPage,
});

type ApptRow = {
  id: string;
  starts_at: string;
  ends_at: string;
  status: AppointmentStatus;
  /** Check-in real do cliente. Alimenta o estado de exibição "chegou". */
  checked_in_at: string | null;
  price: number;
  client: { name: string; phone: string } | null;
  professional: { name: string } | null;
  service: { name: string } | null;
};

const SEM_AGENDAMENTOS: ApptRow[] = [];

function TodayOperationalPage() {
  const { shop } = useActiveShop({ kind: "admin" });
  // o dia é o da loja (não o do navegador) e vira sozinho à meia-noite
  const [dia, setDia] = useState(() => hojeNaLoja());
  useEffect(() => {
    const relogio = setInterval(() => setDia(hojeNaLoja()), 10_000);
    return () => clearInterval(relogio);
  }, []);
  // agendamentos presos à loja e ao dia que os carregaram (troca de loja ou de dia
  // não mostra nem deixa marcar chegada nos anteriores)
  const chave = shop ? `${shop.id}|${dia}` : null;
  const { dados: appts, iniciar, emVigor } = useDadosDaLoja<ApptRow[]>(chave, SEM_AGENDAMENTOS);
  const [loading, setLoading] = useState(true);
  const statusFn = useServerFn(setAppointmentStatusServer);
  const checkInFn = useServerFn(checkInPelaEquipe);
  // falta: o mesmo caminho da Agenda (marcarFalta); o banco grava o evento de cobrança
  // junto com o status (migração 20261124001920)
  const [faltaPara, setFaltaPara] = useState<AlvoDaFalta | null>(null);
  // a confirmação é da loja em que foi aberta: trocou de loja, ela some E é descartada
  // (voltar para a loja antiga não pode reabrir a confirmação velha sozinha)
  const faltaVisivel = faltaPara && faltaPara.shopId === shop?.id ? faltaPara : null;
  if (faltaPara && !faltaVisivel) setFaltaPara(null);

  async function confirmarFalta(alvo: AlvoDaFalta) {
    setFaltaPara(null);
    const r = await marcarFalta({ gravarStatus: statusFn }, alvo.shopId, alvo.appointmentId);
    if (r.tipo === "status_falhou")
      toast.error("Não foi possível marcar a falta. Confira a conexão e tente de novo.");
    else if (r.tipo === "status_recusado") toast.error(mensagemDoStatus(r.code));
    else if (r.tipo === "sem_confirmacao") toast.warning(MENSAGEM_FALTA_SEM_CONFIRMACAO);
    else toast.success(mensagemDaFaltaRegistrada(r.valorGravado));
    void load();
  }

  const load = useCallback(async () => {
    if (!shop || !chave) {
      setLoading(false);
      return;
    }
    // um load() antigo (de antes da troca) não toca em nada
    if (!emVigor(chave)) return;
    const carga = iniciar(chave);
    setLoading(true);
    const { data, error } = await supabase
      .from("appointments")
      .select(
        "id, starts_at, ends_at, status, checked_in_at, price, client:clients(name, phone), professional:professionals(name), service:services(name)",
      )
      .eq("shop_id", shop.id)
      .gte("starts_at", instanteNaLoja(dia, "00:00").toISOString())
      .lt("starts_at", instanteNaLoja(somarDias(dia, 1), "00:00").toISOString())
      .order("starts_at", { ascending: true });

    if (!carga.vale()) return;
    if (error) toast.error("Erro ao carregar agenda: " + error.message);
    else carga.gravar((data ?? []) as ApptRow[]);
    setLoading(false);
  }, [shop, chave, dia, iniciar, emVigor]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Só valores que o enum `appointment_status` aceita de fato. */
  async function updateStatus(id: string, status: AppointmentStatus) {
    if (!shop) return;
    // falta não é um clique só: pede confirmação com a prévia da cobrança (F18)
    if (status === "no_show") {
      const appt = appts.find((a) => a.id === id);
      setFaltaPara({
        shopId: shop.id,
        appointmentId: id,
        descricao: appt
          ? `${appt.client?.name || "Cliente"} às ${formatTimeBR(appt.starts_at)}${
              appt.service?.name ? ` (${appt.service.name})` : ""
            }`
          : "Atendimento selecionado",
      });
      return;
    }
    const result = await statusFn({ data: { shopId: shop.id, appointmentId: id, status } });
    if (!result.ok) {
      toast.error(mensagemDoStatus(result.code));
      void load();
      return;
    }
    toast.success(
      status === "completed"
        ? result.idempotentHit
          ? "Atendimento já estava concluído."
          : `Atendimento concluído com ${result.consumptionsCreated} baixa(s) de insumo.`
        : "Status atualizado",
    );
    void load();
  }

  /**
   * Chegada do cliente: grava `checked_in_at` e confirma, pela função do banco
   * (checkInPelaEquipe -> brizu_checkin_atendimento, migração 20261124001920). O
   * UPDATE direto pelo navegador falhava para todo mundo ("permission denied":
   * a sessão só lê appointments). Só atendimento em aberto; a falta só volta pelo
   * desfazer da gerência.
   */
  async function checkIn(id: string) {
    if (!shop) return;
    // só na loja em vigor (o id pode ser de uma lista antiga)
    try {
      const r = await checkInFn({ data: { shopId: shop.id, appointmentId: id } });
      if (r.ok) {
        toast.success(r.ja_feito ? "A chegada já estava registrada." : "Chegada registrada");
      } else {
        toast.error(
          r.code === "EM_FALTA"
            ? "Este atendimento está marcado como falta. A gerência pode desfazer a falta antes de registrar a chegada."
            : r.code === "ENCERRADO"
              ? "Este atendimento já foi encerrado (cancelado ou concluído)."
              : r.code === "LOJA_SOMENTE_LEITURA"
                ? MENSAGEM_LOJA_SOMENTE_LEITURA
                : r.code === "SEM_SESSAO"
                  ? "Sua sessão expirou. Entre de novo para registrar a chegada."
                  : "Esse agendamento não é mais desta loja. A lista foi atualizada.",
        );
      }
    } catch {
      toast.error("Não foi possível registrar a chegada. Confira a conexão e tente de novo.");
    }
    void load();
  }

  const upcoming = appts.filter((a) => emAberto(a.status));
  const completed = appts.filter((a) => encerrado(a.status));

  return (
    <div className="space-y-6 max-w-4xl mx-auto p-4 pb-24 animate-in fade-in slide-in-from-bottom-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Operação de Hoje</h1>
          <p className="text-sm text-muted-foreground">
            {rotuloDia(dia, { weekday: "long", day: "numeric", month: "long" })}
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={load} disabled={loading}>
          <RefreshCcw className={cn("h-4 w-4 mr-2", loading && "animate-spin")} />
          Atualizar
        </Button>
      </div>

      {/* varredura da LOJA (não só de hoje nem depende da lista ter carregado) */}
      <FaltasSemRegistro shopId={shop?.id ?? null} atualizacao={appts} />

      {loading ? (
        <div className="space-y-4">
          {[1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-32 w-full rounded-2xl" />
          ))}
        </div>
      ) : appts.length === 0 ? (
        <Card className="border-dashed py-12 text-center">
          <CardContent className="space-y-3">
            <CalendarDays className="h-12 w-12 text-muted-foreground mx-auto opacity-20" />
            <div className="space-y-1">
              <p className="font-medium">Nenhum agendamento para hoje</p>
              <p className="text-sm text-muted-foreground">Sua agenda está livre por enquanto.</p>
            </div>
            <Button asChild>
              <Link to="/admin/agenda">Abrir Agenda</Link>
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-8">
          <section className="space-y-4">
            <h2 className="text-sm font-bold text-muted-foreground flex items-center gap-2">
              <Clock className="h-4 w-4 text-gold-ink" /> Próximos Atendimentos
            </h2>
            <div className="grid gap-4">
              {upcoming.map((appt) => (
                <ApptOperationalCard
                  key={appt.id}
                  appt={appt}
                  onUpdate={updateStatus}
                  onCheckIn={checkIn}
                />
              ))}
              {upcoming.length === 0 && (
                <p className="text-sm text-muted-foreground italic">
                  Não há atendimentos pendentes para o restante do dia.
                </p>
              )}
            </div>
          </section>

          {completed.length > 0 && (
            <section className="space-y-4">
              <h2 className="text-sm font-bold text-muted-foreground flex items-center gap-2 opacity-60">
                <CheckCircle2 className="h-4 w-4" /> Concluídos / Outros
              </h2>
              <div className="grid gap-3 opacity-60 grayscale-[0.5]">
                {completed.map((appt) => (
                  <ApptOperationalCard
                    key={appt.id}
                    appt={appt}
                    onUpdate={updateStatus}
                    onCheckIn={checkIn}
                  />
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {/*
       * Botão flutuante de novo agendamento.
       * Antes não tinha onClick nenhum — clicar não fazia nada. Ele agora leva
       * para a Agenda, que é onde o agendamento realmente é criado.
       * Não abrimos aqui o QuickBookingDialog porque ele exige `professionalId`
       * e horário vindos do clique na grade; esta tela não tem esse contexto e
       * escolher um profissional por conta própria inventaria a alocação.
       */}
      <Button
        asChild
        // 7rem de distância: o botão de suporte (WhatsApp) ocupa o canto, com 64 px de largura a 24 px da
        // borda; este fica ao lado dele, com 24 px de folga, em vez de ficar por cima
        className="fixed bottom-[calc(1.5rem+env(safe-area-inset-bottom))] right-[calc(7rem+env(safe-area-inset-right))] h-14 w-14 rounded-full shadow-2xl bg-gold hover:bg-gold/90 text-gold-foreground p-0"
      >
        <Link
          to="/admin/agenda"
          aria-label="Abrir a Agenda para agendar"
          title="Abrir a Agenda para agendar"
        >
          <CalendarPlus className="h-6 w-6" aria-hidden="true" />
        </Link>
      </Button>

      <ConfirmarFalta
        alvo={faltaVisivel}
        onCancelar={() => setFaltaPara(null)}
        onConfirmar={(alvo) => void confirmarFalta(alvo)}
      />
    </div>
  );
}

function mensagemDoStatus(code: string): string {
  return code === "INSUFFICIENT_STOCK"
    ? "Estoque insuficiente. Reponha o insumo antes de concluir o atendimento."
    : code === "LEGACY_COMPLETED"
      ? "Atendimento antigo já concluído. Nenhuma baixa retroativa foi feita."
      : code === "INVALID_STATE"
        ? "Este atendimento não pode mais ser alterado: ele já foi encerrado."
        : code === "NOT_FOUND"
          ? "Atendimento não encontrado ou sem acesso."
          : code === "READ_ONLY"
            ? MENSAGEM_LOJA_SOMENTE_LEITURA
            : code === "ARRIVED"
              ? MENSAGEM_CLIENTE_JA_CHEGOU
              : code === "SESSION_EXPIRED"
                ? MENSAGEM_SESSAO_EXPIRADA
                : "Não foi possível atualizar o atendimento.";
}

function ApptOperationalCard({
  appt,
  onUpdate,
  onCheckIn,
}: {
  appt: ApptRow;
  onUpdate: (id: string, s: AppointmentStatus) => void;
  onCheckIn: (id: string) => void;
}) {
  const uiStatus = toUiStatus(appt.status, appt.checked_in_at);
  const statusDef = getStatusDef(uiStatus);
  const StatusIcon = statusDef.icon;

  return (
    <Card className="overflow-hidden border-gold/5 hover:border-gold/20 transition-[color,background-color,border-color,box-shadow,opacity,transform] group">
      <CardContent className="p-0">
        <div className="flex flex-col sm:flex-row">
          {/* Time & Professional Sidebar */}
          <div className="bg-muted/30 p-4 sm:w-32 flex sm:flex-col items-center justify-between sm:justify-center gap-2 border-b sm:border-b-0 sm:border-r border-border/50">
            <span className="text-lg font-black tracking-tighter">
              {formatTimeBR(appt.starts_at)}
            </span>
            <div className="flex flex-col items-center">
              <Badge
                variant="outline"
                className="text-xs font-bold py-0 h-5 bg-background border-gold/20"
              >
                {appt.professional?.name?.split(" ")[0] || "Staff"}
              </Badge>
            </div>
          </div>

          {/* Main Info */}
          <div className="flex-1 p-4 flex flex-col justify-center min-w-0">
            <div className="flex items-start justify-between gap-2 mb-1">
              <h3 className="font-bold text-lg truncate">{appt.client?.name || "Cliente Final"}</h3>
              <div
                className={cn(
                  "flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-bold border",
                  statusDef.bgClass,
                  statusDef.borderClass,
                  statusDef.textClass,
                )}
              >
                <StatusIcon className="h-3 w-3" />
                {statusDef.label}
              </div>
            </div>
            <div className="text-sm text-muted-foreground flex items-center gap-2">
              <Scissors className="h-3 w-3 text-gold-ink" />
              <span className="truncate">{appt.service?.name || "Serviço"}</span>
              <span className="text-border">•</span>
              <span className="font-medium text-foreground">{formatMoney(appt.price)}</span>
            </div>
          </div>

          {/* Actions */}
          <div className="p-4 flex items-center gap-2 border-t sm:border-t-0 sm:border-l border-border/50 bg-muted/10">
            {uiStatus === "arrived" ? (
              <Button
                size="sm"
                className="flex-1 sm:flex-none gap-1 bg-status-sucesso hover:bg-status-sucesso/90 text-white"
                onClick={() => onUpdate(appt.id, "completed")}
              >
                <CheckCircle2 className="h-4 w-4" /> Concluir
              </Button>
            ) : appt.status === "confirmed" || appt.status === "pending" ? (
              <Button
                size="sm"
                className="flex-1 sm:flex-none gap-1 bg-status-chegou hover:bg-status-chegou/90 text-white"
                onClick={() => onCheckIn(appt.id)}
              >
                <UserCheck className="h-4 w-4" /> Chegou
              </Button>
            ) : null}

            {!encerrado(appt.status) && (
              <div className="flex gap-1">
                {/* cliente que já chegou não vira falta (o banco também recusa: JA_CHEGOU) */}
                {!appt.checked_in_at && (
                  <Button
                    size="icon"
                    variant="ghost"
                    className="h-9 w-9 text-status-faltou-fg hover:bg-status-faltou-bg"
                    onClick={() => onUpdate(appt.id, "no_show")}
                    aria-label={`Marcar falta de ${appt.client?.name || "cliente"} às ${formatTimeBR(appt.starts_at)}`}
                    title="Marcar falta"
                  >
                    <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                  </Button>
                )}
                <Button
                  size="icon"
                  variant="ghost"
                  className="h-9 w-9 text-muted-foreground hover:bg-muted"
                  onClick={() => onUpdate(appt.id, "canceled")}
                  aria-label={`Cancelar o atendimento de ${appt.client?.name || "cliente"} às ${formatTimeBR(appt.starts_at)}`}
                  title="Cancelar atendimento"
                >
                  <XCircle className="h-4 w-4" aria-hidden="true" />
                </Button>
              </div>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
