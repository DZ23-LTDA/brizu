import { useCallback, useEffect, useRef, useState } from "react";
import { CalendarClock, Loader2, UserRoundCog } from "lucide-react";
import { toast } from "sonner";

import {
  ConfirmarConflitoGoogle,
  type MotivoDoAviso,
} from "@/components/agenda/confirmar-conflito-google";
import { EscolhaDoValor } from "@/components/agenda/escolha-do-valor";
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
  argumentosDoVisto,
  ehConflitoGoogle,
  ehForaDoExpediente,
  ehConflitoDeGravacaoNaAgenda,
  MENSAGEM_AGENDA_MEXIDA,
  MENSAGEM_OUTRA_PESSOA_MUDOU,
  mensagemDoMover,
  type RespostaMover,
  type VistoNaTela,
} from "@/lib/agenda-acoes";
import {
  argumentosDaEscolha,
  type EscolhaDoValor as Escolha,
  type TrocaDeValor,
} from "@/lib/agenda/troca-de-valor";
import type { SlotOut } from "@/lib/availability.server";
import { formatDateBR, formatTimeBR } from "@/lib/comum/format";
import { diaNaLoja, hojeNaLoja } from "@/lib/shop-clock";

/** O que a equipe já respondeu para ESTE pedido. */
type Confirmados = { google: boolean; expediente: boolean; valor?: Escolha };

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
  trocar = false,
  fuso,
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
  /**
   * A1b: o mesmo diálogo, para TROCAR o profissional (e escolher um horário livre dele). A lista de profissionais
   * vem do servidor já filtrada (ativos e que atendem o serviço); a recusa final é do banco.
   */
  trocar?: boolean;
  /** Fuso da loja (shops.timezone): o dia que abre, o horário atual e o primeiro dia da lista. */
  fuso: string;
}) {
  const [aberto, setAberto] = useState(false);
  // o atendimento como estava ao abrir: a grade relida por trás não muda o que a pessoa viu
  const [visto, setVisto] = useState<VistoNaTela>({ profissional: profissionalId, inicio });
  const [dia, setDia] = useState(() => diaNaLoja(inicio, fuso));
  const [slots, setSlots] = useState<SlotOut[]>([]);
  const [carregando, setCarregando] = useState(false);
  const [erroDaLista, setErroDaLista] = useState<string | null>(null);
  const [escolhido, setEscolhido] = useState<SlotOut | null>(null);
  // trocar profissional: quem pode receber o atendimento e quem foi escolhido
  const [profissionais, setProfissionais] = useState<Array<{ id: string; name: string }> | null>(
    null,
  );
  const [erroProfissionais, setErroProfissionais] = useState<string | null>(null);
  const [profEscolhido, setProfEscolhido] = useState<{ id: string; name: string } | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [recusa, setRecusa] = useState<string | null>(null);
  // o aviso pendente e o que a equipe já confirmou antes dele (expediente e depois Google)
  const [aviso, setAviso] = useState<{ motivo: MotivoDoAviso; confirmados: Confirmados } | null>(
    null,
  );
  const [escolha, setEscolha] = useState<{ troca: TrocaDeValor; confirmados: Confirmados } | null>(
    null,
  );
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
      // trocar: sem profissional escolhido ainda, não há lista de horários
      if (trocar && !profEscolhido) {
        setSlots([]);
        return;
      }
      const { getRescheduleAvailability } = await import("@/lib/availability.functions");
      const r = await getRescheduleAvailability({
        data: {
          appointmentId,
          dateISO: dia,
          ...(trocar ? { professionalId: profEscolhido!.id } : {}),
        },
      });
      if (meu !== pedidoDaLista.current) return;
      setSlots((r.slots ?? []) as SlotOut[]);
    } catch {
      if (meu !== pedidoDaLista.current) return;
      setErroDaLista("Não foi possível carregar os horários.");
      setSlots([]);
    } finally {
      if (meu === pedidoDaLista.current) setCarregando(false);
    }
  }, [appointmentId, dia, trocar, profEscolhido]);

  useEffect(() => {
    if (!aberto) return;
    setEscolhido(null);
    void carregar();
  }, [aberto, carregar]);

  function abrir() {
    setVisto({ profissional: profissionalId, inicio });
    setDia(diaNaLoja(inicio, fuso));
    setRecusa(null);
    setEscolhido(null);
    setProfEscolhido(null);
    setProfissionais(null);
    setErroProfissionais(null);
    setAberto(true);
  }

  const carregarProfissionais = useCallback(async () => {
    setErroProfissionais(null);
    try {
      const { listarProfissionaisParaTroca } = await import("@/lib/availability.functions");
      const r = await listarProfissionaisParaTroca({ data: { appointmentId } });
      setProfissionais(r.profissionais);
    } catch {
      setProfissionais(null);
      setErroProfissionais("Não foi possível carregar os profissionais.");
    }
  }, [appointmentId]);
  useEffect(() => {
    if (aberto && trocar) void carregarProfissionais();
  }, [aberto, trocar, carregarProfissionais]);

  async function remarcar(confirmados: Confirmados) {
    if (!escolhido || emAndamento.current) return;
    emAndamento.current = true;
    setEnviando(true);
    setRecusa(null);
    try {
      let r: RespostaMover;
      try {
        const { data, error } = await supabase.rpc("brizu_mover_atendimento", {
          _appointment_id: appointmentId,
          _professional_id: trocar
            ? (profEscolhido?.id ?? "")
            : escolhido.professional_id || (profissionalId ?? ""),
          _starts_at: escolhido.starts_at,
          _confirmar_google: confirmados.google,
          _confirmar_expediente: confirmados.expediente,
          ...argumentosDaEscolha(confirmados.valor),
          ...argumentosDoVisto(visto),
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
      if (!r.ok && r.code === "VALOR_DIFERENTE" && r.troca) {
        // nada mudou: a equipe escolhe entre o combinado e o valor novo
        setEscolha({ troca: r.troca, confirmados });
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
      if (!r.ok && r.code === "OUTRA_PESSOA_MUDOU") {
        // fecha: para tentar de novo, a pessoa abre outra vez e vê como ficou
        toast.error(MENSAGEM_OUTRA_PESSOA_MUDOU);
        setAberto(false);
        onIncerto?.();
        return;
      }
      if (!r.ok) {
        setRecusa(mensagemDoMover(r.code, fuso, r.ate, r.minutos));
        setEscolhido(null);
        void carregar();
        return;
      }
      toast.success(
        trocar
          ? `Profissional trocado para ${profEscolhido?.name ?? "o novo profissional"}, ${formatDateBR(escolhido.starts_at, fuso)} às ${escolhido.label}`
          : `Remarcado para ${formatDateBR(escolhido.starts_at, fuso)} às ${escolhido.label}`,
      );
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
        aria-label={
          trocar ? `Trocar profissional de ${descricao}` : `Remarcar atendimento de ${descricao}`
        }
        onClick={abrir}
      >
        {trocar ? (
          <UserRoundCog className="mr-1.5 h-4 w-4" aria-hidden="true" />
        ) : (
          <CalendarClock className="mr-1.5 h-4 w-4" aria-hidden="true" />
        )}
        {trocar ? "Trocar profissional" : "Remarcar"}
      </Button>

      <Dialog open={aberto} onOpenChange={(v) => !enviando && setAberto(v)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{trocar ? "Trocar profissional" : "Remarcar atendimento"}</DialogTitle>
            <DialogDescription>
              {trocar
                ? `Hoje: ${formatDateBR(inicio, fuso)} às ${formatTimeBR(inicio, fuso)}. Escolha quem passa a atender e um horário livre dele.`
                : `Hoje: ${formatDateBR(inicio, fuso)} às ${formatTimeBR(inicio, fuso)}. Escolha o novo dia e horário; o profissional continua o mesmo.`}
            </DialogDescription>
          </DialogHeader>

          {trocar && (
            <div className="space-y-2">
              <p id="trocar-profissional-rotulo" className="text-sm font-medium">
                Novo profissional
              </p>
              {erroProfissionais ? (
                <div role="alert" className="space-y-2 text-sm text-destructive">
                  <p>{erroProfissionais}</p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void carregarProfissionais()}
                  >
                    Tentar de novo
                  </Button>
                </div>
              ) : profissionais === null ? (
                <div
                  className="flex justify-center p-2"
                  role="status"
                  aria-label="Carregando profissionais"
                >
                  <Loader2
                    className="h-5 w-5 animate-spin text-muted-foreground"
                    aria-hidden="true"
                  />
                </div>
              ) : profissionais.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  Nenhum outro profissional ativo faz este serviço. Ajuste os serviços dele no
                  cadastro.
                </p>
              ) : (
                <div
                  className="flex flex-wrap gap-2"
                  role="group"
                  aria-labelledby="trocar-profissional-rotulo"
                >
                  {profissionais.map((p) => (
                    <Button
                      key={p.id}
                      type="button"
                      variant={profEscolhido?.id === p.id ? "default" : "outline"}
                      aria-pressed={profEscolhido?.id === p.id}
                      disabled={enviando}
                      className="h-11"
                      onClick={() => {
                        setProfEscolhido(p);
                        setEscolhido(null);
                        setRecusa(null);
                      }}
                    >
                      {p.name}
                    </Button>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="space-y-2">
            <Label htmlFor="remarcar-painel-dia">Novo dia</Label>
            <Input
              id="remarcar-painel-dia"
              type="date"
              value={dia}
              min={hojeNaLoja(new Date(), fuso)}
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
            ) : trocar && !profEscolhido ? (
              <p className="text-sm text-muted-foreground">
                Escolha o profissional para ver os horários.
              </p>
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
              {trocar
                ? escolhido
                  ? `Trocar para ${profEscolhido?.name ?? ""} às ${escolhido.label}`
                  : "Trocar profissional"
                : escolhido
                  ? `Remarcar para ${escolhido.label}`
                  : "Remarcar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {escolha && (
        <EscolhaDoValor
          troca={escolha.troca}
          motivo={`${profEscolhido?.name ?? "O novo profissional"} atende este serviço com outro valor ou outra duração.`}
          onCancelar={() => setEscolha(null)}
          onConfirmar={(valor) => {
            setEscolha(null);
            void remarcar({ ...escolha.confirmados, valor });
          }}
        />
      )}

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
