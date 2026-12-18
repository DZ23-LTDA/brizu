import { useCallback, useEffect, useRef, useState } from "react";
import { CalendarClock, Loader2 } from "lucide-react";
import { toast } from "sonner";

import {
  ConfirmarConflitoGoogle,
  type MotivoDoAviso,
} from "@/components/agenda/confirmar-conflito-google";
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
import { supabase } from "@/integrations/supabase/client";
import {
  ehConflitoGoogle,
  ehForaDoExpediente,
  ehConflitoDeGravacaoNaAgenda,
  MENSAGEM_AGENDA_MEXIDA,
  mensagemDoMover,
  type RespostaMover,
} from "@/lib/agenda-acoes";
import type { SlotOut } from "@/lib/availability.server";
import { formatDateBR, formatTimeBR } from "@/lib/comum/format";
import { diaNaLoja, hojeNaLoja } from "@/lib/shop-clock";

/**
 * Remarcar pelo detalhe do atendimento (A1 da Agenda, G0 de 2026-12-17): dia e
 * horário novos, com o mesmo profissional. Serve ao celular, onde o arraste briga
 * com a rolagem. É o MESMO caminho do arraste: brizu_mover_atendimento confere a
 * equipe, o estado, o choque de horário (trava do profissional), o bloqueio, o
 * expediente e o Google, e grava o histórico. A lista vem de getRescheduleAvailability,
 * que não esconde o horário atual do próprio atendimento.
 */
export function RemarcarAtendimento({
  appointmentId,
  profissionalId,
  lojaId,
  inicio,
  descricao,
  onRemarcado,
  onIncerto,
}: {
  appointmentId: string;
  profissionalId: string | null;
  lojaId?: string;
  inicio: string;
  /** "Ana às 10:00 (Corte)": entra no nome do botão, que o leitor de tela lê. */
  descricao: string;
  onRemarcado: () => void;
  /**
   * A resposta se perdeu (rede, 5xx): o banco pode ter gravado. A tela relê a grade sem
   * fechar o detalhe, para não mostrar o horário velho como se nada tivesse mudado.
   */
  onIncerto?: () => void;
}) {
  const [aberto, setAberto] = useState(false);
  const [dia, setDia] = useState(() => diaNaLoja(inicio));
  const [slots, setSlots] = useState<SlotOut[]>([]);
  const [carregando, setCarregando] = useState(false);
  const [erroDaLista, setErroDaLista] = useState<string | null>(null);
  const [escolhido, setEscolhido] = useState<SlotOut | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [recusa, setRecusa] = useState<string | null>(null);
  // o aviso pendente e o que a equipe já confirmou antes dele (expediente e depois Google)
  const [aviso, setAviso] = useState<{
    motivo: MotivoDoAviso;
    confirmados: { google: boolean; expediente: boolean };
  } | null>(null);
  // a resposta de uma lista antiga não pode sobrescrever a de um dia escolhido depois
  const pedidoDaLista = useRef(0);
  // um confirmar só por vez, mesmo com dois toques seguidos antes de o estado mudar
  const emAndamento = useRef(false);

  const carregar = useCallback(async () => {
    const meu = ++pedidoDaLista.current;
    setCarregando(true);
    setErroDaLista(null);
    try {
      // carregada só ao abrir o diálogo: o resto da Agenda não depende dela
      const { getRescheduleAvailability } = await import("@/lib/availability.functions");
      const r = await getRescheduleAvailability({ data: { appointmentId, dateISO: dia } });
      if (meu !== pedidoDaLista.current) return;
      setSlots((r.slots ?? []) as SlotOut[]);
    } catch {
      if (meu !== pedidoDaLista.current) return;
      setErroDaLista("Não foi possível carregar os horários.");
      setSlots([]);
    } finally {
      if (meu === pedidoDaLista.current) setCarregando(false);
    }
  }, [appointmentId, dia]);

  useEffect(() => {
    if (!aberto) return;
    setEscolhido(null);
    void carregar();
  }, [aberto, carregar]);

  function abrir() {
    setDia(diaNaLoja(inicio));
    setRecusa(null);
    setEscolhido(null);
    setAberto(true);
  }

  async function remarcar(confirmados: { google: boolean; expediente: boolean }) {
    if (!escolhido || emAndamento.current) return;
    emAndamento.current = true;
    setEnviando(true);
    setRecusa(null);
    try {
      let r: RespostaMover;
      try {
        const { data, error } = await supabase.rpc("brizu_mover_atendimento", {
          _appointment_id: appointmentId,
          _professional_id: escolhido.professional_id || (profissionalId ?? ""),
          _starts_at: escolhido.starts_at,
          _confirmar_google: confirmados.google,
          _confirmar_expediente: confirmados.expediente,
        });
        if (error || !data) throw error ?? new Error("resposta vazia");
        r = data as RespostaMover;
      } catch (e) {
        const mexida = ehConflitoDeGravacaoNaAgenda(e);
        setRecusa(
          mexida
            ? MENSAGEM_AGENDA_MEXIDA
            : "Não foi possível remarcar. Confira a conexão e tente de novo.",
        );
        // 40P01 e 40001 não gravaram nada; qualquer outra falha pode ter gravado antes de a
        // resposta se perder
        if (!mexida) onIncerto?.();
        setEscolhido(null);
        void carregar();
        return;
      }
      const motivo: MotivoDoAviso | null = r.ok
        ? null
        : ehForaDoExpediente(r.code)
          ? "expediente"
          : ehConflitoGoogle(r.code)
            ? "google"
            : null;
      if (motivo && !confirmados[motivo]) {
        // nada mudou: a equipe decide no aviso (mesmo componente do arraste)
        setAviso({ motivo, confirmados });
        return;
      }
      if (!r.ok) {
        setRecusa(mensagemDoMover(r.code, r.ate));
        setEscolhido(null);
        void carregar();
        return;
      }
      toast.success(`Remarcado para ${formatDateBR(escolhido.starts_at)} às ${escolhido.label}`);
      try {
        const { syncAppointmentToGoogle } = await import("@/lib/google/google-calendar.functions");
        void syncAppointmentToGoogle({ data: { appointmentId } }).catch(() => {});
      } catch {
        /* a sincronização é de melhor esforço */
      }
      setAberto(false);
      onRemarcado();
    } finally {
      emAndamento.current = false;
      setEnviando(false);
    }
  }

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        aria-label={`Remarcar atendimento de ${descricao}`}
        onClick={abrir}
      >
        <CalendarClock className="mr-1.5 h-4 w-4" aria-hidden="true" />
        Remarcar
      </Button>

      <Dialog open={aberto} onOpenChange={(v) => !enviando && setAberto(v)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remarcar atendimento</DialogTitle>
            <DialogDescription>
              Hoje: {formatDateBR(inicio)} às {formatTimeBR(inicio)}. Escolha o novo dia e horário;
              o profissional continua o mesmo.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2">
            <Label htmlFor="remarcar-painel-dia">Novo dia</Label>
            <Input
              id="remarcar-painel-dia"
              type="date"
              value={dia}
              min={hojeNaLoja()}
              disabled={enviando}
              onChange={(e) => {
                if (e.target.value) setDia(e.target.value);
              }}
            />
          </div>

          {recusa && (
            <p role="alert" className="text-sm text-destructive">
              {recusa}
            </p>
          )}

          <div className="min-h-24">
            {carregando ? (
              <div
                className="flex justify-center p-4"
                role="status"
                aria-label="Carregando horários"
              >
                <Loader2
                  className="h-5 w-5 animate-spin text-muted-foreground"
                  aria-hidden="true"
                />
              </div>
            ) : erroDaLista ? (
              <div role="alert" className="space-y-2 text-sm text-destructive">
                <p>{erroDaLista}</p>
                <Button type="button" size="sm" variant="outline" onClick={() => void carregar()}>
                  Tentar de novo
                </Button>
              </div>
            ) : slots.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Sem horário livre neste dia. Tente outro dia.
              </p>
            ) : (
              <div
                className="grid grid-cols-3 gap-2 sm:grid-cols-4"
                role="group"
                aria-label="Horários livres"
              >
                {slots.map((s) => (
                  <Button
                    key={s.starts_at}
                    type="button"
                    variant={escolhido?.starts_at === s.starts_at ? "default" : "outline"}
                    aria-pressed={escolhido?.starts_at === s.starts_at}
                    disabled={enviando}
                    className="h-11 min-w-11"
                    onClick={() => setEscolhido(s)}
                  >
                    {s.label}
                  </Button>
                ))}
              </div>
            )}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={enviando}
              onClick={() => setAberto(false)}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              disabled={!escolhido || enviando}
              onClick={() => void remarcar({ google: false, expediente: false })}
            >
              {enviando ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden="true" />
              ) : null}
              {escolhido ? `Remarcar para ${escolhido.label}` : "Remarcar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmarConflitoGoogle
        aberto={aviso !== null}
        acao="mover"
        motivo={aviso?.motivo}
        lojaId={lojaId}
        onCancelar={() => setAviso(null)}
        onConfirmar={() => {
          const pendente = aviso;
          setAviso(null);
          if (!pendente) return;
          // o MESMO pedido, com mais este aviso confirmado
          void remarcar({ ...pendente.confirmados, [pendente.motivo]: true });
        }}
      />
    </>
  );
}
