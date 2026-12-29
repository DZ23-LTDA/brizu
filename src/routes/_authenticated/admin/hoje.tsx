import { quemNoHorario } from "@/components/agenda/quem-no-horario";
import { emAberto, encerrado } from "@/lib/estados-agendamento";
import { precoDoAtendimento } from "@/lib/agenda/valor-do-servico";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import {
  CalendarDays,
  Clock,
  CheckCircle2,
  CalendarPlus,
  RefreshCcw,
  Scissors,
} from "lucide-react";
import { HistoricoSobDemanda } from "@/components/agenda/historico-sob-demanda";
import { ObservacaoDoCliente } from "@/components/agenda/observacao-do-cliente";
import { useObservacoesDoCliente } from "@/hooks/use-observacoes-do-cliente";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useActiveShop } from "@/hooks/use-active-shop";
import { useDadosDaLoja } from "@/hooks/use-dados-da-loja";
import { supabase } from "@/integrations/supabase/client";
import { formatTimeBR } from "@/lib/comum/format";
import { getStatusDef, toUiStatus } from "@/lib/appointment-status";
import type { AppointmentStatus } from "@/integrations/supabase/types-helpers";
import { cn } from "@/lib/utils";
import { hojeNaLoja, instanteNaLoja, rotuloDia, somarDias, relogioDaLoja } from "@/lib/shop-clock";
import { toast } from "sonner";
import { Skeleton } from "@/components/ui/skeleton";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { setAppointmentStatusServer } from "@/lib/financeiro/consumption.functions";
import { useRegistrarChegada } from "@/hooks/use-registrar-chegada";
import { AcoesDoAtendimento } from "@/components/agenda/acoes-do-atendimento";
import { AbrirComanda } from "@/components/comandas/abrir-comanda";
import {
  MENSAGEM_FALTA_SEM_CONFIRMACAO,
  marcarFalta,
  mensagemDaFaltaRegistrada,
} from "@/lib/marcar-falta";
import {
  MENSAGEM_PROFISSIONAL_AUSENTE,
  MENSAGEM_SO_A_DONA_CANCELA,
  MENSAGEM_CLIENTE_JA_CHEGOU,
  MENSAGEM_LOJA_SOMENTE_LEITURA,
} from "@/lib/loja/loja-somente-leitura";
import { MENSAGEM_SESSAO_EXPIRADA } from "@/lib/agenda-acoes";
import {
  cancelarComDevolucao,
  type RespostaDoCancelamento,
  type Devolucao,
  avisarComandaAberta,
} from "@/lib/financeiro/devolver-no-cancelamento";
import { FixarValorFinal } from "@/components/agenda/fixar-valor-final";
import type { AlvoDoValorFinal } from "@/lib/agenda/valor-final";
import { ConfirmarFalta, type AlvoDaFalta } from "@/components/agenda/confirmar-falta";
import { TEXTOS_DO_PAGO } from "@/lib/financeiro/pago-no-cancelamento";
import { FaltasSemRegistro } from "@/components/agenda/faltas-sem-registro";
import { ContestacoesDePagamento } from "@/components/agenda/contestacoes-de-pagamento";
import { SaidasPedidas } from "@/components/admin/saidas-pedidas";
import { DevolucoesQueFalharam } from "@/components/agenda/devolucoes-que-falharam";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { AVISO_SESSAO_VENCIDA, mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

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
  preco_a_confirmar: boolean;
  client: { name: string; phone: string } | null;
  /** R61: quem é atendido, quando não é o dono da ficha */
  atendido_nome?: string | null;
  professional: { name: string } | null;
  service: { name: string } | null;
};

const SEM_AGENDAMENTOS: ApptRow[] = [];

function TodayOperationalPage() {
  const doRamo = useTextoDoRamo();
  const { shop } = useActiveShop({ kind: "admin" });
  const fuso = relogioDaLoja(shop);
  // o dia é o da loja (não o do navegador nem o de Brasília) e vira sozinho à meia-noite dela:
  // o relógio só redesenha a tela quando o dia muda
  const dia = hojeNaLoja(new Date(), fuso);
  const [, anotarDia] = useState(dia);
  useEffect(() => {
    const relogio = setInterval(() => anotarDia(hojeNaLoja(new Date(), fuso)), 10_000);
    return () => clearInterval(relogio);
  }, [fuso]);
  // agendamentos presos à loja e ao dia que os carregaram (troca de loja ou de dia
  // não mostra nem deixa marcar chegada nos anteriores)
  const chave = shop ? `${shop.id}|${dia}|${shop.timezone}` : null;
  const {
    dados: appts,
    carregado,
    iniciar,
    emVigor,
  } = useDadosDaLoja<ApptRow[]>(chave, SEM_AGENDAMENTOS);
  const [loading, setLoading] = useState(true);
  // a última leitura desta loja e deste dia falhou: nunca vira "agenda livre"
  // sessaoVencida: tentar de novo não resolve, a pessoa precisa entrar de novo
  const [falha, setFalha] = useState<{ chave: string; sessaoVencida: boolean } | null>(null);
  const falhou = falha !== null && falha.chave === chave;
  const statusFn = useServerFn(setAppointmentStatusServer);
  // falta: o mesmo caminho da Agenda (marcarFalta); o banco grava o evento de cobrança
  // junto com o status (migração 20261124001920)
  const [faltaPara, setFaltaPara] = useState<AlvoDaFalta | null>(null);
  // a confirmação é da loja em que foi aberta: trocou de loja, ela some E é descartada
  // (voltar para a loja antiga não pode reabrir a confirmação velha sozinha)
  const faltaVisivel = faltaPara && faltaPara.shopId === shop?.id ? faltaPara : null;
  if (faltaPara && !faltaVisivel) setFaltaPara(null);
  // cancelar também pede confirmação (a mesma caixa da falta); mesma regra de loja
  const [cancelarPara, setCancelarPara] = useState<AlvoDaFalta | null>(null);
  const cancelarVisivel = cancelarPara && cancelarPara.shopId === shop?.id ? cancelarPara : null;
  if (cancelarPara && !cancelarVisivel) setCancelarPara(null);
  // serviço "a partir de" ou "a combinar": o banco só conclui depois do valor final (mesma regra de loja)
  const [valorPara, setValorPara] = useState<AlvoDoValorFinal | null>(null);
  const valorVisivel = valorPara && valorPara.shopId === shop?.id ? valorPara : null;
  if (valorPara && !valorVisivel) setValorPara(null);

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
        "id, starts_at, ends_at, status, checked_in_at, price, preco_a_confirmar, client_id, atendido_nome, client:clients(name, phone), professional:professionals(name), service:services(name)",
      )
      .eq("shop_id", shop.id)
      .gte("starts_at", instanteNaLoja(dia, "00:00", shop.timezone).toISOString())
      .lt("starts_at", instanteNaLoja(somarDias(dia, 1), "00:00", shop.timezone).toISOString())
      .order("starts_at", { ascending: true });

    if (!carga.vale()) return;
    if (error) {
      // o aviso fica na tela com "Tentar de novo"; a lista anterior (se havia) continua
      setFalha({
        chave,
        sessaoVencida: mensagemDeErroParaTela(error, "") === AVISO_SESSAO_VENCIDA,
      });
    } else {
      setFalha(null);
      carga.gravar((data ?? []) as ApptRow[]);
    }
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
          ? `${appt.client?.name || doRamo("Cliente")} às ${formatTimeBR(appt.starts_at, fuso)}${
              appt.service?.name ? ` (${appt.service.name})` : ""
            }`
          : "Atendimento selecionado",
      });
      return;
    }
    if (status === "canceled") {
      const appt = appts.find((a) => a.id === id);
      setCancelarPara({
        shopId: shop.id,
        appointmentId: id,
        descricao: appt
          ? `${appt.client?.name || doRamo("Cliente")} às ${formatTimeBR(appt.starts_at, fuso)}${
              appt.service?.name ? ` (${appt.service.name})` : ""
            }`
          : "Atendimento selecionado",
      });
      return;
    }
    return gravarStatus(id, status);
  }

  async function confirmarCancelamento(alvo: AlvoDaFalta, devolucao: Devolucao | null) {
    setCancelarPara(null);
    // a confirmação é da loja em que foi aberta: se a loja mudou no meio, não grava
    if (alvo.shopId !== shop?.id) return;
    await cancelarComDevolucao(
      () => gravarStatus(alvo.appointmentId, "canceled", devolucao),
      devolucao,
    );
  }

  /** Serviço "a partir de" ou "a combinar": pede o valor final antes de concluir ou de abrir a comanda. */
  function pedirValorFinal(id: string) {
    if (!shop) return;
    const appt = appts.find((a) => a.id === id);
    setValorPara({
      shopId: shop.id,
      appointmentId: id,
      descricao: appt
        ? `${appt.client?.name || doRamo("Cliente")} às ${formatTimeBR(appt.starts_at, fuso)}${
            appt.service?.name ? ` (${appt.service.name})` : ""
          }`
        : "Atendimento selecionado",
      anunciado: Number(appt?.price ?? 0),
    });
  }

  async function gravarStatus(
    id: string,
    status: AppointmentStatus,
    devolucao: Devolucao | null = null,
  ): Promise<RespostaDoCancelamento> {
    if (!shop) return { ok: false };
    const result = await statusFn({
      data: {
        shopId: shop.id,
        appointmentId: id,
        status,
        ...(devolucao ? { devolver: devolucao } : {}),
      },
    });
    if (!result.ok && result.code === "PRICE_TO_CONFIRM") {
      pedirValorFinal(id);
      return result;
    }
    if (!result.ok) {
      toast.error(mensagemDoStatus(result.code));
      void load();
      return result;
    }
    toast.success(
      status === "completed"
        ? result.idempotentHit
          ? "Atendimento já estava concluído."
          : `Atendimento concluído com ${result.consumptionsCreated} baixa(s) de insumo.`
        : "Status atualizado",
    );
    avisarComandaAberta(result);
    void load();
    return result;
  }

  /**
   * Chegada do cliente: grava `checked_in_at` e confirma, pela função do banco
   * (checkInPelaEquipe -> brizu_checkin_atendimento, migração 20261124001920). O
   * UPDATE direto pelo navegador falhava para todo mundo ("permission denied":
   * a sessão só lê appointments). Só atendimento em aberto; a falta só volta pelo
   * desfazer da gerência.
   */
  const checkIn = useRegistrarChegada(shop?.id, () => load());

  const observacoes = useObservacoesDoCliente(appts.map((a) => a.id));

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
      <FaltasSemRegistro shopId={shop?.id ?? null} fuso={fuso} atualizacao={appts} />
      <DevolucoesQueFalharam shopId={shop?.id ?? null} fuso={fuso} atualizacao={appts} />
      <ContestacoesDePagamento shopId={shop?.id ?? null} fuso={fuso} atualizacao={appts} />
      {shop && <SaidasPedidas shopId={shop.id} fuso={fuso} />}

      {falhou ? (
        <AvisoDeErro
          mensagem={
            falha?.sessaoVencida
              ? AVISO_SESSAO_VENCIDA
              : carregado
                ? "Não foi possível atualizar os agendamentos de hoje. A lista abaixo pode estar desatualizada."
                : "Não foi possível carregar os agendamentos de hoje."
          }
          onTentar={() => void load()}
          tentando={loading}
        />
      ) : null}

      {loading && !(falhou && carregado) ? (
        <div className="space-y-4">
          {[1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-32 w-full rounded-2xl" />
          ))}
        </div>
      ) : !carregado ? null : appts.length === 0 ? (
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
                  observacao={observacoes.textos.get(appt.id)}
                  shopId={shop?.id}
                  fuso={fuso}
                  onUpdate={updateStatus}
                  onFaltaValorFinal={pedirValorFinal}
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
                    observacao={observacoes.textos.get(appt.id)}
                    shopId={shop?.id}
                    fuso={fuso}
                    onUpdate={updateStatus}
                    onFaltaValorFinal={pedirValorFinal}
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
        className="fixed bottom-[calc(1.5rem+env(safe-area-inset-bottom))] right-[calc(1.5rem+env(safe-area-inset-right))] h-14 w-14 rounded-full shadow-2xl bg-gold hover:bg-gold/90 text-gold-foreground p-0"
      >
        <Link
          to="/admin/agenda"
          aria-label="Abrir a Agenda para agendar"
          title="Abrir a Agenda para agendar"
        >
          <CalendarPlus className="h-6 w-6" aria-hidden="true" />
        </Link>
      </Button>

      {valorVisivel && (
        <FixarValorFinal
          key={valorVisivel.appointmentId}
          alvo={valorVisivel}
          onFechar={() => setValorPara(null)}
          onFixado={(alvo, concluir) => {
            setValorPara(null);
            if (concluir) void gravarStatus(alvo.appointmentId, "completed");
            else {
              toast.success("Valor final gravado.");
              void load();
            }
          }}
        />
      )}
      <ConfirmarFalta
        acao="cancelamento"
        alvo={cancelarVisivel}
        onCancelar={() => setCancelarPara(null)}
        onConfirmar={(alvo, devolucao) => void confirmarCancelamento(alvo, devolucao)}
      />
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
            : code === "SIGNAL_OWNER"
              ? MENSAGEM_SO_A_DONA_CANCELA
              : code === "ABSENT"
                ? MENSAGEM_PROFISSIONAL_AUSENTE
                : code === "ARRIVED"
                  ? MENSAGEM_CLIENTE_JA_CHEGOU
                  : code === "SESSION_EXPIRED"
                    ? MENSAGEM_SESSAO_EXPIRADA
                    : code === "PAYMENT_CHANGED"
                      ? TEXTOS_DO_PAGO.valorMudou
                      : code === "REFUND_ALREADY_REQUESTED"
                        ? TEXTOS_DO_PAGO.devolucaoJaPedida
                        : code === "REFUND_TRANSFER_PENDING"
                          ? TEXTOS_DO_PAGO.repasseARefazer
                          : "Não foi possível atualizar o atendimento.";
}

function ApptOperationalCard({
  appt,
  shopId,
  fuso,
  onUpdate,
  onFaltaValorFinal,
  onCheckIn,
  observacao,
}: {
  appt: ApptRow;
  /** o que o cliente escreveu ao agendar */
  observacao?: string;
  shopId: string | undefined;
  /** Fuso da loja (shops.timezone) para toda hora do cartão. */
  fuso: string;
  onUpdate: (id: string, s: AppointmentStatus) => void;
  onFaltaValorFinal: (appointmentId: string) => void;
  onCheckIn: (id: string) => void;
}) {
  const doRamo = useTextoDoRamo();
  const uiStatus = toUiStatus(appt.status, appt.checked_in_at);
  const statusDef = getStatusDef(uiStatus);
  // R61: quem senta na cadeira primeiro; quem agendou embaixo
  const quem = quemNoHorario(appt, doRamo("Cliente"));
  const StatusIcon = statusDef.icon;

  return (
    <Card className="overflow-hidden border-gold/5 hover:border-gold/20 transition-[color,background-color,border-color,box-shadow,opacity,transform] group">
      <CardContent className="p-0">
        <div className="flex flex-col sm:flex-row">
          {/* Time & Professional Sidebar */}
          <div className="bg-muted/30 p-4 sm:w-32 flex sm:flex-col items-center justify-between sm:justify-center gap-2 border-b sm:border-b-0 sm:border-r border-border/50">
            <span className="text-lg font-black tracking-tighter">
              {formatTimeBR(appt.starts_at, fuso)}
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
              <div className="min-w-0">
                <h3 className="font-bold text-lg truncate">{quem.principal}</h3>
                {quem.por && (
                  <p className="text-xs text-muted-foreground truncate">por {quem.por}</p>
                )}
              </div>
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
              <span className="font-medium text-foreground">{precoDoAtendimento(appt)}</span>
            </div>
          </div>

          {/* ações: a tabela única por situação (src/lib/agenda/acoes-da-situacao.ts) */}
          <div className="p-4 flex items-center gap-2 border-t sm:border-t-0 sm:border-l border-border/50 bg-muted/10">
            <AcoesDoAtendimento
              fuso={fuso}
              atendimento={{
                status: appt.status,
                checked_in_at: appt.checked_in_at,
                starts_at: appt.starts_at,
                clientName: appt.client?.name || doRamo("cliente"),
              }}
              onAcao={(acao) => {
                if (acao === "confirmar") onUpdate(appt.id, "confirmed");
                else if (acao === "chegou") onCheckIn(appt.id);
                else if (acao === "concluir") onUpdate(appt.id, "completed");
                else if (acao === "faltou") onUpdate(appt.id, "no_show");
                else if (acao === "cancelar") onUpdate(appt.id, "canceled");
              }}
              secundaria={(acao) =>
                acao === "comanda" && shopId ? (
                  <AbrirComanda
                    shopId={shopId}
                    appointmentId={appt.id}
                    descricao={`${appt.client?.name || doRamo("cliente")} às ${formatTimeBR(appt.starts_at, fuso)}`}
                    onFaltaValorFinal={onFaltaValorFinal}
                  />
                ) : null
              }
            />
          </div>
        </div>
        <div className="border-t border-border/50 px-4 pb-2">
          <ObservacaoDoCliente texto={observacao} />
          <HistoricoSobDemanda
            appointmentId={appt.id}
            fuso={fuso}
            descricao={`${appt.client?.name || doRamo("cliente")} às ${formatTimeBR(appt.starts_at, fuso)}`}
          />
        </div>
      </CardContent>
    </Card>
  );
}
