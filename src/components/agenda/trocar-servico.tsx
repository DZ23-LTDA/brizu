import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Loader2, Scissors } from "lucide-react";
import { toast } from "sonner";

import { CLASSE_DO_SELECT } from "@/components/agenda/blocks-panel";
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
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import {
  avisoDaTroca,
  mensagemDaTrocaDeServico,
  recusaDoValorNovo,
  type RespostaDaTroca,
} from "@/lib/agenda/troca-de-servico";
import {
  argumentosDaEscolha,
  type EscolhaDoValor as Escolha,
  type TrocaDeValor,
} from "@/lib/agenda/troca-de-valor";
import {
  ehConflitoDeGravacaoNaAgenda,
  ehConflitoGoogle,
  ehForaDoExpediente,
  MENSAGEM_AGENDA_MEXIDA,
  MENSAGEM_OUTRA_PESSOA_MUDOU,
} from "@/lib/agenda-acoes";

type Servico = { id: string; name: string };
/** O que a equipe já respondeu para ESTE pedido. */
type Confirmados = { google: boolean; expediente: boolean; valor?: Escolha };

/**
 * Trocar só o serviço, no mesmo horário e com o mesmo profissional. O banco (brizu_trocar_servico) confere a equipe, o dinheiro,
 * a comanda e a agenda, e pergunta quando o valor ou a duração muda.
 */
export function TrocarServico({
  appointmentId,
  lojaId,
  profissional,
  servicoAtual,
  descricao,
  fuso,
  onTrocado,
  onReler,
}: {
  appointmentId: string;
  lojaId: string;
  profissional: { id: string; name: string };
  servicoAtual: string;
  /** "Ana às 10:00 (Corte)": entra no nome do botão, que o leitor de tela lê. */
  descricao: string;
  fuso: string;
  onTrocado: () => void;
  /** O atendimento pode ter mudado: a grade é relida sem fechar o diálogo. */
  onReler?: () => void;
}) {
  const campo = useId();
  const [aberto, setAberto] = useState(false);
  // o serviço ao abrir: a grade relida por trás não muda o que a pessoa viu
  const [visto, setVisto] = useState(servicoAtual);
  const [servicos, setServicos] = useState<Servico[] | null>(null);
  const [erroDaLista, setErroDaLista] = useState(false);
  const [escolhido, setEscolhido] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [recusa, setRecusa] = useState<string | null>(null);
  const [pergunta, setPergunta] = useState<{
    troca: TrocaDeValor;
    confirmados: Confirmados;
  } | null>(null);
  const [aviso, setAviso] = useState<{ motivo: MotivoDoAviso; confirmados: Confirmados } | null>(
    null,
  );
  // um pedido só por vez, mesmo com dois toques antes de o estado mudar
  const emAndamento = useRef(false);

  const carregar = useCallback(async () => {
    setErroDaLista(false);
    setServicos(null);
    const { data, error } = await supabase
      .from("professional_services")
      .select("service:services!inner(id, name)")
      .eq("shop_id", lojaId)
      .eq("professional_id", profissional.id)
      .eq("service.active", true);
    if (error) {
      setErroDaLista(true);
      return;
    }
    setServicos(data.map((v) => v.service).sort((a, b) => a.name.localeCompare(b.name, "pt-BR")));
  }, [lojaId, profissional.id]);
  useEffect(() => {
    if (aberto) void carregar();
  }, [aberto, carregar]);

  const opcoes = servicos?.filter((s) => s.id !== visto);
  const servico = opcoes?.find((s) => s.id === escolhido);

  async function trocar(confirmados: Confirmados) {
    if (!servico || emAndamento.current) return;
    emAndamento.current = true;
    setEnviando(true);
    setRecusa(null);
    try {
      const { data, error } = await supabase.rpc("brizu_trocar_servico", {
        _appointment_id: appointmentId,
        _service_id: servico.id,
        _servico_visto: visto,
        _confirmar_google: confirmados.google,
        _confirmar_expediente: confirmados.expediente,
        ...argumentosDaEscolha(confirmados.valor),
      });
      if (error || !data) {
        // o impasse não gravou nada; qualquer outra falha pode ter gravado antes de a resposta se perder
        setRecusa(
          ehConflitoDeGravacaoNaAgenda(error)
            ? MENSAGEM_AGENDA_MEXIDA
            : "Não foi possível confirmar a troca. Confira o atendimento antes de tentar de novo.",
        );
        onReler?.();
        return;
      }
      const r = data as RespostaDaTroca;
      if (r.ok) {
        const { titulo, detalhe } = avisoDaTroca(r, servico.name);
        toast.success(titulo, { description: detalhe });
        void import("@/lib/google/google-calendar.functions")
          .then((m) => m.syncAppointmentToGoogle({ data: { appointmentId } }))
          .catch(() => {}); // de melhor esforço: a fila de eventos faz o mesmo trabalho
        setAberto(false);
        onTrocado();
        return;
      }
      if (r.code === "VALOR_DIFERENTE" && r.troca) {
        setPergunta({ troca: r.troca, confirmados });
        return;
      }
      if (r.code === "OUTRA_PESSOA_MUDOU") {
        // fecha: para tentar de novo, a pessoa abre outra vez e vê como ficou
        toast.error(MENSAGEM_OUTRA_PESSOA_MUDOU);
        setAberto(false);
        onReler?.();
        return;
      }
      const motivo: MotivoDoAviso | null = ehForaDoExpediente(r.code)
        ? "expediente"
        : ehConflitoGoogle(r.code)
          ? "google"
          : null;
      if (motivo && !confirmados[motivo]) {
        setAviso({ motivo, confirmados });
        return;
      }
      setRecusa(mensagemDaTrocaDeServico(r, fuso));
      onReler?.();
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
        aria-label={`Trocar o serviço de ${descricao}`}
        onClick={() => {
          setVisto(servicoAtual);
          setEscolhido("");
          setRecusa(null);
          setAberto(true);
        }}
      >
        <Scissors className="mr-1.5 h-4 w-4" aria-hidden="true" />
        Trocar o serviço
      </Button>

      <Dialog open={aberto} onOpenChange={(v) => !enviando && setAberto(v)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Trocar o serviço</DialogTitle>
            <DialogDescription>O horário e o profissional continuam os mesmos.</DialogDescription>
          </DialogHeader>

          {erroDaLista ? (
            <div role="alert" className="space-y-2 text-sm text-destructive">
              <p>Não foi possível carregar os serviços.</p>
              <Button type="button" size="sm" variant="outline" onClick={() => void carregar()}>
                Tentar de novo
              </Button>
            </div>
          ) : !opcoes ? (
            <div className="flex justify-center p-2" role="status" aria-label="Carregando serviços">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-hidden="true" />
            </div>
          ) : opcoes.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {profissional.name} não faz outro serviço. Ajuste os serviços no cadastro do
              profissional.
            </p>
          ) : (
            <div className="space-y-2">
              <Label htmlFor={campo}>Novo serviço</Label>
              <select
                id={campo}
                className={CLASSE_DO_SELECT}
                value={escolhido}
                disabled={enviando}
                onChange={(e) => {
                  setEscolhido(e.target.value);
                  setRecusa(null);
                }}
              >
                <option value="">Escolha o serviço</option>
                {opcoes.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {recusa && (
            <p role="alert" className="text-sm text-destructive">
              {recusa}
            </p>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={enviando}
              onClick={() => setAberto(false)}
            >
              Voltar
            </Button>
            <Button
              type="button"
              disabled={!servico || enviando}
              onClick={() => void trocar({ google: false, expediente: false })}
            >
              {enviando && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden="true" />}
              {servico ? `Trocar para ${servico.name}` : "Trocar o serviço"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {pergunta && (
        <EscolhaDoValor
          troca={pergunta.troca}
          motivo={`${servico?.name ?? "O serviço novo"} tem outro valor ou duração.`}
          recusaDoNovo={recusaDoValorNovo}
          onCancelar={() => setPergunta(null)}
          onConfirmar={(valor) => {
            setPergunta(null);
            void trocar({ ...pergunta.confirmados, valor });
          }}
        />
      )}

      <ConfirmarConflitoGoogle
        aberto={aviso !== null}
        acao="trocar"
        motivo={aviso?.motivo}
        lojaId={lojaId}
        onCancelar={() => setAviso(null)}
        onConfirmar={() => {
          const pendente = aviso;
          setAviso(null);
          // o MESMO pedido, com mais este aviso confirmado
          if (pendente) void trocar({ ...pendente.confirmados, [pendente.motivo]: true });
        }}
      />
    </>
  );
}
