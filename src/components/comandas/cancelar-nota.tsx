import { useServerFn } from "@tanstack/react-start";
import { useId, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import { ErroComMensagemPronta } from "@/lib/comum/erro-com-mensagem-pronta";
import { formatCents } from "@/lib/comum/format";
import {
  cancelamentoAndando,
  EXPLICACAO,
  MOTIVOS_DO_CANCELAMENTO,
  RAZOES_DO_CANCELAMENTO,
  RECUSAS_DO_CANCELAMENTO,
  temDocumentoOuTelefone,
  TEXTO_DO_CANCELAMENTO,
  type NotaNaTela,
  type RazaoDoCancelamento,
} from "@/lib/fiscal/nota";
import { cancelarNota } from "@/lib/fiscal/nota.functions";

type Props = {
  shopId: string;
  nota: NonNullable<NotaNaTela["nota"]>;
  /** dona ou sócia */
  pode: boolean;
  /** o app já consegue cancelar */
  aberto: boolean;
  onMudou: () => void;
};

/** O cancelamento de uma nota emitida: em que pé está e, para a dona e a sócia, pedir ou conferir de novo. */
export function CancelarNota({ shopId, nota, pode, aberto, onMudou }: Props) {
  const doRamo = useTextoDoRamo();
  const id = useId();
  const cancelar = useServerFn(cancelarNota);
  const [dialogo, setDialogo] = useState(false);
  const [razao, setRazao] = useState<RazaoDoCancelamento | null>(null);
  const [explicacao, setExplicacao] = useState("");
  const [conferindo, setConferindo] = useState(false);
  const c = nota.cancelamento;
  const semDefinicao = c?.estado === "sem_definicao";

  /** pedido nulo: confere de novo o que ficou sem definição */
  const enviar = async (pedido: { razao: RazaoDoCancelamento; explicacao: string } | null) => {
    const r = await cancelar({ data: { shopId, notaId: nota.id, pedido } });
    onMudou();
    if (!r.ok) throw new ErroComMensagemPronta(RECUSAS_DO_CANCELAMENTO[r.porque]);
  };

  const confirmar = async () => {
    const texto = explicacao.trim();
    if (!razao || texto.length < EXPLICACAO.min)
      throw new ErroComMensagemPronta(RECUSAS_DO_CANCELAMENTO.motivo_invalido);
    if (temDocumentoOuTelefone(texto))
      throw new ErroComMensagemPronta(RECUSAS_DO_CANCELAMENTO.explicacao_com_dado);
    await enviar({ razao, explicacao: texto });
    toast.success("Cancelamento pedido. Avisamos aqui quando o emissor confirmar.");
    setRazao(null);
    setExplicacao("");
  };

  const conferirDeNovo = async () => {
    setConferindo(true);
    try {
      await enviar(null);
      toast.success("Estamos conferindo de novo com o emissor.");
    } catch (e) {
      toast.error(
        e instanceof ErroComMensagemPronta ? e.message : "Não deu para conferir agora. Repita.",
      );
    } finally {
      setConferindo(false);
    }
  };

  return (
    <div className="space-y-2 text-sm">
      {c && c.estado !== "cancelada" ? (
        <div role="status" className="space-y-1">
          <p className="font-medium">{TEXTO_DO_CANCELAMENTO[c.estado]}</p>
          {c.motivo ? <p>{MOTIVOS_DO_CANCELAMENTO[c.motivo]}</p> : null}
          {c.detalhe ? (
            <details>
              <summary className="min-h-11 cursor-pointer py-2.5">Detalhes para o contador</summary>
              <p className="text-muted-foreground [overflow-wrap:anywhere]">{c.detalhe}</p>
            </details>
          ) : null}
        </div>
      ) : null}

      {!pode || cancelamentoAndando(c?.estado) ? null : !aberto ? (
        <p className="text-muted-foreground">
          Para cancelar esta nota, use o site do emissor ou da prefeitura.
        </p>
      ) : semDefinicao ? (
        <Button
          variant="outline"
          className="min-h-11"
          disabled={conferindo}
          onClick={() => void conferirDeNovo()}
        >
          {conferindo ? "Conferindo…" : "Conferir de novo"}
        </Button>
      ) : (
        <Button variant="outline" className="min-h-11" onClick={() => setDialogo(true)}>
          {c ? "Pedir o cancelamento de novo" : "Cancelar nota"}
        </Button>
      )}

      <ConfirmarAcao
        aberto={dialogo}
        onFechar={() => setDialogo(false)}
        titulo="Cancelar esta nota fiscal?"
        descricao={
          <span className="block space-y-4 text-left">
            <span className="block">
              Nota {nota.numero ? `nº ${nota.numero}, ` : ""}de {formatCents(nota.valorCentavos)}. O
              cancelamento não tem volta e {doRamo("não devolve dinheiro ao cliente")}. Na dúvida,
              fale antes com o contador.
            </span>
            <span role="radiogroup" aria-labelledby={`${id}-razao`} className="block space-y-1">
              <span id={`${id}-razao`} className="block font-medium text-foreground">
                Por que cancelar
              </span>
              {(Object.keys(RAZOES_DO_CANCELAMENTO) as RazaoDoCancelamento[]).map((r) => (
                <label key={r} className="flex min-h-11 items-center gap-2 text-foreground">
                  <input
                    type="radio"
                    className="h-5 w-5"
                    name={`${id}-razao`}
                    checked={razao === r}
                    onChange={() => setRazao(r)}
                  />
                  {RAZOES_DO_CANCELAMENTO[r]}
                </label>
              ))}
            </span>
            <span className="block space-y-1.5">
              <Label htmlFor={`${id}-explicacao`} className="text-foreground">
                Explique em uma frase
              </Label>
              <Textarea
                id={`${id}-explicacao`}
                value={explicacao}
                maxLength={EXPLICACAO.max}
                aria-describedby={`${id}-explicacao-ajuda`}
                onChange={(e) => setExplicacao(e.target.value)}
              />
              <span id={`${id}-explicacao-ajuda`} className="block">
                Pelo menos {EXPLICACAO.min} letras. O texto vai para o emissor e a prefeitura:{" "}
                {doRamo("não escreva nome, CPF nem telefone do cliente")}.
              </span>
            </span>
          </span>
        }
        rotuloConfirmar="Cancelar nota"
        rotuloCancelar="Voltar"
        onConfirmar={confirmar}
      />
    </div>
  );
}
