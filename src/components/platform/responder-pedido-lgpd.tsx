import { useCallback, useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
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
import { Textarea } from "@/components/ui/textarea";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { PALAVRA_DE_CONFIRMACAO } from "@/lib/lgpd/pedidos.functions";
import {
  abrirPedidoLgpdNaPlataforma,
  responderPedidoLgpdNaPlataforma,
  type PedidoAbertoPelaPlataforma,
} from "@/lib/lgpd/plataforma-atende.functions";
import {
  AVISE_A_PESSOA,
  GESTAO_VOLTOU,
  SAI_NA_ANONIMIZACAO,
  outrasPessoasDoPedido,
} from "@/lib/lgpd/textos-dos-pedidos";

export type AcaoDaPlataforma = "apagar" | "recusar";

const valido = (t: string) => t.trim().length >= 10 && t.trim().length <= 500;

/** A plataforma responde no lugar da gestão que não consegue entrar. Abrir mostra quem pediu e fica registrado. */
export function ResponderPedidoLgpd({
  pedidoId,
  acao,
  onFechar,
  onRespondido,
}: {
  pedidoId: string;
  acao: AcaoDaPlataforma;
  onFechar: () => void;
  onRespondido: () => void;
}) {
  const abrir = useServerFn(abrirPedidoLgpdNaPlataforma);
  const responder = useServerFn(responderPedidoLgpdNaPlataforma);
  const [pedido, setPedido] = useState<PedidoAbertoPelaPlataforma | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [palavra, setPalavra] = useState("");
  const [viDocumento, setViDocumento] = useState(false);
  const [motivo, setMotivo] = useState("");
  const [justificativa, setJustificativa] = useState("");
  const [enviando, setEnviando] = useState(false);

  /** Nada foi feito, e a lista precisa ser lida de novo. */
  const semAcao = useCallback(
    (situacao: "gestao_com_acesso" | "ja_respondido") => {
      toast.info(
        situacao === "gestao_com_acesso"
          ? GESTAO_VOLTOU
          : "Este pedido já tinha sido respondido ou cancelado; nada foi feito agora.",
      );
      onRespondido();
    },
    [onRespondido],
  );

  const carregar = useCallback(
    async (cancelado: () => boolean = () => false) => {
      setErro(null);
      try {
        const r = await abrir({ data: { pedidoId } });
        if (cancelado()) return;
        if (r.situacao === "aberto") setPedido(r);
        else semAcao(r.situacao);
      } catch (e) {
        if (!cancelado()) setErro(mensagemDeErroParaTela(e, "Não foi possível carregar."));
      }
    },
    [abrir, pedidoId, semAcao],
  );

  useEffect(() => {
    let cancelado = false;
    void carregar(() => cancelado);
    return () => {
      cancelado = true;
    };
  }, [carregar]);

  const falta = acao === "apagar" && pedido?.origem === "telefone" && pedido.conferencia === null;
  const pronto =
    pedido !== null &&
    (!pedido.gestao_mudou_depois || valido(justificativa)) &&
    (acao === "apagar"
      ? palavra.trim() === PALAVRA_DE_CONFIRMACAO && (!falta || viDocumento)
      : valido(motivo));

  async function confirmar() {
    if (!pedido || !pronto) return;
    setEnviando(true);
    try {
      const comum = {
        pedidoId,
        ...(pedido.gestao_mudou_depois ? { justificativa: justificativa.trim() } : {}),
      };
      const r = await responder({
        data:
          acao === "apagar"
            ? {
                ...comum,
                acao,
                confirmacao: PALAVRA_DE_CONFIRMACAO,
                ...(falta ? { conferencia: "documento" as const } : {}),
              }
            : { ...comum, acao, motivo: motivo.trim() },
      });
      if (r === "gestao_com_acesso" || r === "ja_respondido") {
        semAcao(r);
        return;
      }
      toast.success(
        pedido.origem !== "titular"
          ? AVISE_A_PESSOA
          : r === "anonimizado"
            ? "Dados apagados. O cliente vê no app que o pedido foi atendido."
            : "Recusa registrada. O cliente vê o motivo no app.",
      );
      onRespondido();
    } catch (e) {
      toast.error(
        mensagemDeErroParaTela(e, "Não foi possível registrar a resposta. Tente de novo."),
      );
      setEnviando(false);
    }
  }

  const titulo = acao === "apagar" ? "Apagar os dados" : "Recusar o pedido";
  return (
    <Dialog open onOpenChange={(v) => !v && !enviando && onFechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{titulo}</DialogTitle>
          <DialogDescription>
            {acao === "apagar"
              ? "Isto não pode ser desfeito. A ficha passa a se chamar “Cliente removido”."
              : "Explique por que o estabelecimento precisa manter os dados."}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm" aria-live="polite">
          {erro ? (
            <>
              <p className="text-destructive">{erro}</p>
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                onClick={() => void carregar()}
              >
                Tentar de novo
              </Button>
            </>
          ) : pedido === null ? (
            <p className="flex items-center gap-2 text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Carregando…
            </p>
          ) : (
            <>
              <p className="font-medium">
                {pedido.cliente ?? "Cliente sem nome"}
                {pedido.final_do_telefone && `, telefone com final ${pedido.final_do_telefone}`}
              </p>
              {acao === "apagar" && (
                <>
                  <div>
                    <p className="font-medium">Some de vez</p>
                    <ul className="mt-1 list-disc space-y-1 pl-5 text-muted-foreground">
                      {SAI_NA_ANONIMIZACAO.map((t) => (
                        <li key={t}>{t}</li>
                      ))}
                    </ul>
                  </div>
                  {outrasPessoasDoPedido(pedido).map((t) => (
                    <p key={t} className="font-medium">
                      {t}
                    </p>
                  ))}
                  {falta && (
                    <label className="flex min-h-11 items-center gap-2">
                      <input
                        type="checkbox"
                        className="h-5 w-5 shrink-0"
                        checked={viDocumento}
                        disabled={enviando}
                        onChange={(e) => setViDocumento(e.target.checked)}
                      />
                      Vi um documento com foto. Não guarde a foto nem o número.
                    </label>
                  )}
                </>
              )}
              {acao === "recusar" && (
                <div className="space-y-2">
                  <Label htmlFor="motivo-da-recusa">Motivo (de 10 a 500 caracteres)</Label>
                  <Textarea
                    id="motivo-da-recusa"
                    value={motivo}
                    maxLength={500}
                    onChange={(e) => setMotivo(e.target.value)}
                    aria-invalid={motivo.length > 0 && !valido(motivo)}
                  />
                </div>
              )}
              {pedido.gestao_mudou_depois && (
                <div className="space-y-2">
                  <p id="gestao-mudou" className="font-medium">
                    A gestão mudou ou foi bloqueada depois deste pedido. O estabelecimento vai ler a
                    sua justificativa.
                  </p>
                  <Label htmlFor="justificativa">
                    Por que a plataforma está respondendo (de 10 a 500 caracteres)
                  </Label>
                  <Textarea
                    id="justificativa"
                    value={justificativa}
                    maxLength={500}
                    onChange={(e) => setJustificativa(e.target.value)}
                    aria-describedby="gestao-mudou"
                    aria-invalid={justificativa.length > 0 && !valido(justificativa)}
                  />
                </div>
              )}
              {acao === "apagar" && (
                <div className="space-y-2">
                  <Label htmlFor="palavra-da-plataforma">
                    Para confirmar, digite {PALAVRA_DE_CONFIRMACAO}
                  </Label>
                  <Input
                    id="palavra-da-plataforma"
                    value={palavra}
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    onChange={(e) => setPalavra(e.target.value)}
                    aria-invalid={palavra.length > 0 && palavra.trim() !== PALAVRA_DE_CONFIRMACAO}
                  />
                </div>
              )}
            </>
          )}
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            disabled={enviando}
            onClick={onFechar}
          >
            Voltar
          </Button>
          <Button
            type="button"
            variant={acao === "apagar" ? "destructive" : "default"}
            className="min-h-11"
            disabled={!pronto || enviando}
            aria-busy={enviando}
            onClick={() => void confirmar()}
          >
            {titulo}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
