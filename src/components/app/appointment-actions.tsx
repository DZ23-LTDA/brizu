/**
 * Cancelar e remarcar, do lado do cliente.
 *
 * Até aqui `/app` listava os próximos agendamentos e não oferecia ação nenhuma:
 * quem precisasse mudar de horário tinha que ligar para a loja. O banco já
 * autorizava as duas operações para o próprio cliente — faltava a tela.
 *
 * Duas regras que o componente respeita e que valem registrar:
 *
 * - O cancelamento mostra a política da loja ANTES de confirmar. Se a loja
 *   cobra 50% abaixo de 24h, o cliente lê isso na hora de decidir, não na
 *   fatura. A política vem de `politica_de_cancelamento_do_agendamento`, que só
 *   devolve linha para quem tem direito de cancelar aquele agendamento.
 * - A remarcação usa `getRescheduleAvailability`, que exclui o horário atual do
 *   cálculo de ocupação. Sem isso o próprio agendamento aparece como conflito.
 *   Grava por `reschedule_appointment_authorized` (só o cliente dono, prazo da
 *   política, choque de horário no banco e histórico). As duas RPCs só ficaram
 *   abertas ao cliente na migração 20261124002000; antes davam "permission denied".
 *
 * Nenhum dos dois botões finge sucesso: as RPCs devolvem `{ok, error}` e o
 * erro é traduzido, não engolido.
 */
import { recusaDoIntervalo } from "@/lib/agenda/intervalo-entre-sessoes";
import { MENSAGEM_TENTE_DE_NOVO, erroDeImpasse } from "@/lib/agenda-acoes";
import { encerrado } from "@/lib/estados-agendamento";
import { diaNaLoja, hojeNaLoja } from "@/lib/shop-clock";
import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { vibrar } from "@/lib/infra/vibrar";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { getRescheduleAvailability } from "@/lib/availability.functions";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { TEXTOS_DO_PAGO } from "@/lib/financeiro/pago-no-cancelamento";
import { pagoDoMeuAgendamento } from "@/lib/financeiro/pago-no-cancelamento.functions";
import { ExemploDoRelogio, NoSeuAparelho } from "@/components/horario/outro-relogio";
import { fusoDaLojaParaCliente, quandoNaLoja } from "@/lib/cliente/fuso-da-loja";
import { formatMoney } from "@/lib/comum/format";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

type AppointmentForActions = {
  id: string;
  starts_at: string;
  status: string;
  /** shops.timezone; nulo quando a leitura da loja falhou */
  fuso: string | null;
};

type Politica = {
  cobra: boolean;
  percentual: number;
  valor: number;
  horas_ate_o_horario: number;
  janela_gratuita_horas: number | null;
};

type SlotOut = {
  starts_at: string;
  ends_at: string;
  label: string;
};

const ERROS: Record<string, string> = {
  appointment_not_found: "Este agendamento não existe mais.",
  already_closed: "Este agendamento já foi encerrado ou já passou e não pode mais ser alterado.",
  shop_read_only:
    "O estabelecimento não está aceitando alterações pelo app agora. Fale com o estabelecimento.",
  not_authorized: "Você não tem permissão para alterar este agendamento.",
  forbidden: "Você não tem permissão para alterar este agendamento.",
  slot_taken: "Esse horário acabou de ser ocupado. Escolha outro.",
  blocked: "O estabelecimento bloqueou esse horário na agenda.",
  invalid_date: "Data inválida.",
  prazo_maximo: "Essa data está longe demais. Escolha uma data mais próxima.",
  invalid_time: "Horário inválido.",
  outside_business_hours:
    "O estabelecimento não atende nesse horário. Escolha um horário da lista.",
  reschedule_window_closed:
    "Está perto demais do horário para remarcar pelo app. Fale com o estabelecimento ou cancele.",
  // reserva viva de pagamento online nesse horário, inclusive a sua, de outro
  // agendamento (20261124002310)
  horario_reservado_pagamento:
    "Esse horário está reservado para um pagamento online em andamento. Escolha outro.",
  // a agenda mudou de profissional no meio, ou o banco desfez um impasse de
  // travas (20261124002310): nada foi gravado
  try_again: MENSAGEM_TENTE_DE_NOVO,
  internal_error: "Não foi possível concluir. Tente novamente.",
};

function traduzir(code: string | null | undefined): string {
  if (!code) return ERROS.internal_error;
  return (
    ERROS[code] ??
    recusaDoIntervalo(code) ??
    mensagemDeErroParaTela(code, ERROS.internal_error, { publico: true })
  );
}

// O dia é o da LOJA (relógio da loja, fuso único da plataforma): a lista
// (getRescheduleAvailability) lê a data no fuso da loja, e um navegador em outro
// fuso perto da meia-noite pediria o dia errado (auditoria 002030, rodada 1).

export function AppointmentActions({
  appointment,
  onChanged,
}: {
  appointment: AppointmentForActions;
  onChanged: () => void;
}) {
  const [cancelOpen, setCancelOpen] = useState(false);
  const [remarcarOpen, setRemarcarOpen] = useState(false);

  // encerrado (concluído, cancelado ou falta) não aceita mais cancelar/remarcar
  if (encerrado(appointment.status)) return null;

  return (
    <>
      <div className="mt-3 flex gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => setRemarcarOpen(true)}
          data-testid="btn-remarcar"
        >
          Remarcar
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="text-destructive hover:text-destructive"
          onClick={() => setCancelOpen(true)}
          data-testid="btn-cancelar"
        >
          Cancelar
        </Button>
      </div>

      <CancelDialog
        appointment={appointment}
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        onChanged={onChanged}
      />
      <RemarcarDialog
        appointment={appointment}
        open={remarcarOpen}
        onOpenChange={setRemarcarOpen}
        onChanged={onChanged}
      />
    </>
  );
}

function CancelDialog({
  appointment,
  open,
  onOpenChange,
  onChanged,
}: {
  appointment: AppointmentForActions;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onChanged: () => void;
}) {
  const fuso = fusoDaLojaParaCliente(appointment.fuso);
  const [politica, setPolitica] = useState<Politica | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [enviando, setEnviando] = useState(false);
  // a política não carregou (erro ou resposta vazia): não deixa cancelar sem o
  // cliente ter visto se há cobrança
  const [semPolitica, setSemPolitica] = useState(false);
  // quanto foi pago online; null = não deu para conferir (não deixa cancelar sem saber)
  const [pagoCentavos, setPagoCentavos] = useState<number | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelado = false;
    setCarregando(true);
    setPolitica(null);
    setSemPolitica(false);
    setPagoCentavos(null);
    (async () => {
      let row: Politica | undefined;
      const lendoPago = pagoDoMeuAgendamento({ data: { appointmentId: appointment.id } })
        .then((r) => (r.ok ? r.saldoCentavos : null))
        .catch(() => null);
      try {
        const { data, error } = await supabase.rpc("politica_de_cancelamento_do_agendamento", {
          _appointment_id: appointment.id,
        });
        // para quem pode cancelar, a função sempre devolve uma linha (com ou
        // sem cobrança); erro ou nada = não sabemos se há cobrança
        row = error ? undefined : ((Array.isArray(data) ? data[0] : data) as Politica | undefined);
      } catch {
        row = undefined;
      }
      const pago = await lendoPago;
      if (!cancelado) {
        setPagoCentavos(pago);
        setPolitica(row ?? null);
        setSemPolitica(!row);
        setCarregando(false);
      }
    })();
    return () => {
      cancelado = true;
    };
  }, [open, appointment.id]);

  async function confirmar() {
    setEnviando(true);
    const { data, error } = await supabase.rpc("cancel_appointment", {
      _appointment_id: appointment.id,
      _reason: "cancelado pelo cliente",
    });
    setEnviando(false);
    const row = (Array.isArray(data) ? data[0] : data) as
      | { ok: boolean; error: string | null }
      | null
      | undefined;
    if (error || !row || row.ok !== true) {
      toast.error(traduzir(row?.error ?? error?.message));
      return;
    }
    vibrar();
    toast.success(
      row.error === "already_canceled"
        ? "Este agendamento já estava cancelado."
        : "Agendamento cancelado.",
    );
    onOpenChange(false);
    onChanged();
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Cancelar agendamento</DialogTitle>
          <DialogDescription>
            {quandoNaLoja(appointment.starts_at, appointment.fuso)}
          </DialogDescription>
          <NoSeuAparelho inicio={appointment.starts_at} fuso={fuso} />
        </DialogHeader>

        {carregando ? (
          <div className="flex justify-center p-4">
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          </div>
        ) : semPolitica ? (
          <p className="text-sm text-destructive" data-testid="erro-politica">
            Não foi possível carregar a política de cancelamento do estabelecimento. Feche e tente
            de novo.
          </p>
        ) : politica?.cobra ? (
          <p className="text-sm" data-testid="aviso-taxa">
            O estabelecimento cobra <strong>{politica.percentual}%</strong> do valor (
            {formatMoney(politica.valor)}) para cancelamentos feitos com menos de{" "}
            {politica.janela_gratuita_horas} horas de antecedência. Faltam{" "}
            {politica.horas_ate_o_horario} horas para o seu horário.
          </p>
        ) : pagoCentavos === 0 ? (
          // com valor pago online, "sem cobrança" enganaria: quem fala é o aviso abaixo
          <p className="text-sm text-muted-foreground" data-testid="aviso-sem-taxa">
            Cancelamento sem cobrança.
          </p>
        ) : null}

        {!carregando && pagoCentavos === null && (
          <p className="text-sm text-destructive" data-testid="erro-pago-online">
            {TEXTOS_DO_PAGO.clienteIndisponivel}
          </p>
        )}
        {!carregando && !!pagoCentavos && (
          <p className="rounded-md bg-muted px-3 py-2 text-sm" data-testid="aviso-pago-online">
            {TEXTOS_DO_PAGO.cliente(pagoCentavos)}
          </p>
        )}

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={enviando}>
            Voltar
          </Button>
          <Button
            variant="destructive"
            onClick={confirmar}
            disabled={enviando || carregando || semPolitica || !politica || pagoCentavos === null}
            data-testid="btn-confirmar-cancelamento"
          >
            {enviando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Confirmar cancelamento
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RemarcarDialog({
  appointment,
  open,
  onOpenChange,
  onChanged,
}: {
  appointment: AppointmentForActions;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onChanged: () => void;
}) {
  const fuso = fusoDaLojaParaCliente(appointment.fuso);
  const [dia, setDia] = useState(() => diaNaLoja(appointment.starts_at, fuso));
  const [slots, setSlots] = useState<SlotOut[]>([]);
  const [carregando, setCarregando] = useState(false);
  const [enviando, setEnviando] = useState<string | null>(null);
  const [erroCarga, setErroCarga] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    setCarregando(true);
    setErroCarga(null);
    try {
      const r = await getRescheduleAvailability({
        data: { appointmentId: appointment.id, dateISO: dia },
      });
      setSlots((r.slots ?? []) as SlotOut[]);
    } catch {
      setErroCarga("Não foi possível carregar os horários.");
      setSlots([]);
    } finally {
      setCarregando(false);
    }
  }, [appointment.id, dia]);

  useEffect(() => {
    if (!open) return;
    void carregar();
  }, [open, carregar]);

  async function escolher(slot: SlotOut) {
    setEnviando(slot.starts_at);
    // A versão do cliente (migração 20261124002000): o banco confere que quem
    // chama é o cliente dono, o estado, o prazo da política, o choque de
    // horário e grava o histórico; a duração é a do agendamento (não vai da tela).
    let data: unknown = null;
    let error: { message: string } | null = null;
    try {
      const resp = await supabase.rpc("reschedule_appointment_authorized", {
        _appointment_id: appointment.id,
        _starts_at: slot.starts_at,
      });
      data = resp.data;
      // impasse de travas no banco (40P01): nada gravado, tentar de novo resolve
      error = erroDeImpasse(resp.error) ? { message: "try_again" } : resp.error;
    } catch {
      // falha de rede: não fica com os horários travados
      error = { message: "internal_error" };
    } finally {
      setEnviando(null);
    }
    const row = (Array.isArray(data) ? data[0] : data) as
      | { ok: boolean; error: string | null }
      | null
      | undefined;
    if (error || !row || row.ok !== true) {
      toast.error(traduzir(row?.error ?? error?.message));
      // Um "slot_taken" significa que a agenda mudou embaixo do cliente:
      // recarregar é a única resposta honesta.
      if (row?.error === "slot_taken") void carregar();
      return;
    }
    vibrar();
    toast.success("Agendamento remarcado.");
    onOpenChange(false);
    onChanged();
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Remarcar agendamento</DialogTitle>
          <DialogDescription>
            Hoje: {quandoNaLoja(appointment.starts_at, appointment.fuso)}
          </DialogDescription>
          <NoSeuAparelho inicio={appointment.starts_at} fuso={fuso} />
        </DialogHeader>

        <div className="space-y-2">
          <Label htmlFor="remarcar-dia">Nova data</Label>
          <Input
            id="remarcar-dia"
            type="date"
            value={dia}
            min={hojeNaLoja(new Date(), fuso)}
            onChange={(e) => setDia(e.target.value)}
            data-testid="input-nova-data"
          />
        </div>

        <div className="min-h-24">
          {carregando ? (
            <div className="flex justify-center p-4">
              <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
            </div>
          ) : erroCarga ? (
            <p className="text-sm text-destructive">{erroCarga}</p>
          ) : slots.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="sem-horarios">
              Sem horários livres nesta data.
            </p>
          ) : (
            <div className="space-y-2">
              <ExemploDoRelogio inicio={slots[0]?.starts_at} fuso={fuso} />
              <div className="grid grid-cols-4 gap-2" data-testid="slots-remarcar">
                {slots.map((s) => (
                  <Button
                    key={s.starts_at}
                    size="sm"
                    variant="outline"
                    disabled={enviando !== null}
                    onClick={() => escolher(s)}
                  >
                    {enviando === s.starts_at ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      s.label
                    )}
                  </Button>
                ))}
              </div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
