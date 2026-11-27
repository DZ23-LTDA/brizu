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
 *
 * Nenhum dos dois botões finge sucesso: as RPCs devolvem `{ok, error}` e o
 * erro é traduzido, não engolido.
 */
import { encerrado } from "@/lib/estados-agendamento";
import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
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
import { formatDateBR, formatMoney, formatTimeBR } from "@/lib/format";

export type AppointmentForActions = {
  id: string;
  starts_at: string;
  status: string;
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
  already_closed: "Este agendamento já foi encerrado e não pode mais ser cancelado.",
  not_authorized: "Você não tem permissão para alterar este agendamento.",
  forbidden: "Você não tem permissão para alterar este agendamento.",
  slot_taken: "Esse horário acabou de ser ocupado. Escolha outro.",
  blocked: "A loja bloqueou esse horário na agenda.",
  invalid_date: "Data inválida.",
  invalid_time: "Horário inválido.",
  internal_error: "Não foi possível concluir. Tente novamente.",
};

function traduzir(code: string | null | undefined): string {
  if (!code) return ERROS.internal_error;
  return ERROS[code] ?? code;
}

function dataLocalISO(d: Date): string {
  const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60_000).toISOString().slice(0, 10);
}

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
  const [politica, setPolitica] = useState<Politica | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelado = false;
    setCarregando(true);
    (async () => {
      const { data } = await supabase.rpc("politica_de_cancelamento_do_agendamento", {
        _appointment_id: appointment.id,
      });
      const row = (Array.isArray(data) ? data[0] : data) as Politica | undefined;
      if (!cancelado) {
        setPolitica(row ?? null);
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
            {formatDateBR(appointment.starts_at)} às {formatTimeBR(appointment.starts_at)}
          </DialogDescription>
        </DialogHeader>

        {carregando ? (
          <div className="flex justify-center p-4">
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          </div>
        ) : politica?.cobra ? (
          <p className="text-sm" data-testid="aviso-taxa">
            A loja cobra <strong>{politica.percentual}%</strong> do valor (
            {formatMoney(politica.valor)}) para cancelamentos feitos com menos de{" "}
            {politica.janela_gratuita_horas} horas de antecedência. Faltam{" "}
            {politica.horas_ate_o_horario} horas para o seu horário.
          </p>
        ) : (
          <p className="text-sm text-muted-foreground" data-testid="aviso-sem-taxa">
            Cancelamento sem cobrança.
          </p>
        )}

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={enviando}>
            Voltar
          </Button>
          <Button
            variant="destructive"
            onClick={confirmar}
            disabled={enviando}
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
  const [dia, setDia] = useState(() => dataLocalISO(new Date(appointment.starts_at)));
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
    const { data, error } = await supabase.rpc("reschedule_appointment", {
      _appointment_id: appointment.id,
      _starts_at: slot.starts_at,
      _ends_at: slot.ends_at,
    });
    setEnviando(null);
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
            Hoje: {formatDateBR(appointment.starts_at)} às {formatTimeBR(appointment.starts_at)}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2">
          <Label htmlFor="remarcar-dia">Nova data</Label>
          <Input
            id="remarcar-dia"
            type="date"
            value={dia}
            min={dataLocalISO(new Date())}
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
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
