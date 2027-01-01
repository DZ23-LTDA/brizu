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
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { CAMPOS_DA_CORRECAO, type CampoDaCorrecao } from "@/lib/lgpd/correcao";
import {
  abrirCorrecaoNaPlataforma,
  corrigirNaPlataforma,
  type CorrecaoNaPlataforma,
  type ResultadoDaCorrecao,
} from "@/lib/lgpd/plataforma-atende.functions";
import { GESTAO_VOLTOU, VI_O_DOCUMENTO } from "@/lib/lgpd/textos-dos-pedidos";

const valido = (t: string) => t.trim().length >= 10 && t.trim().length <= 500;
const nomeDoCampo = (c: CampoDaCorrecao) => CAMPOS_DA_CORRECAO.find((x) => x.valor === c)!.texto;
/** AAAA-MM-DD vira DD/MM/AAAA; o resto fica como veio. */
const mostrar = (v: string | null) =>
  v ? v.replace(/^(\d{4})-(\d{2})-(\d{2})$/, "$3/$2/$1") : "em branco";
const SO_O_ESTABELECIMENTO =
  "Este pedido fala de dados que só o estabelecimento pode ver. Ele continua aberto.";

type Item = CorrecaoNaPlataforma["campos"][number];
type Contato = Extract<ResultadoDaCorrecao, { situacao: "aberto" }>["contato"];

/** Por que a plataforma não mexe neste campo. */
function explicacao(item: Item): string {
  if (item.situacao === "corrigido") return "Já corrigido.";
  if (item.situacao === "sem_valor")
    return "Não há valor confirmado para este dado. O pedido continua aberto.";
  if (item.situacao === "com_conta")
    return "Esta pessoa tem conta no Brizu. O telefone e o e-mail só mudam pela conta dela.";
  return SO_O_ESTABELECIMENTO;
}

/** A plataforma aplica só o que a pessoa pediu, um campo por vez. Ela não digita valor nem vê a ficha. */
export function CorrigirPelaPlataforma({
  pedidoId,
  onFechar,
  onRespondido,
}: {
  pedidoId: string;
  onFechar: () => void;
  onRespondido: () => void;
}) {
  const abrir = useServerFn(abrirCorrecaoNaPlataforma);
  const corrigir = useServerFn(corrigirNaPlataforma);
  const [pedido, setPedido] = useState<CorrecaoNaPlataforma | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [viDocumento, setViDocumento] = useState(false);
  const [justificativa, setJustificativa] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [contato, setContato] = useState<Contato | null>(null);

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

  const pronto =
    pedido !== null &&
    (!pedido.falta_conferir || viDocumento) &&
    (!pedido.gestao_mudou_depois || valido(justificativa));

  async function agir(campo?: CampoDaCorrecao) {
    if (!pedido) return;
    setEnviando(true);
    try {
      const r = await corrigir({
        data: {
          pedidoId,
          ...(campo ? { campo } : {}),
          ...(campo && pedido.falta_conferir ? { conferencia: "documento" as const } : {}),
          ...(campo && pedido.gestao_mudou_depois ? { justificativa: justificativa.trim() } : {}),
        },
      });
      if (r.situacao === "gestao_com_acesso" || r.situacao === "ja_respondido") {
        semAcao(r.situacao);
        return;
      }
      if (r.situacao === "atendido") {
        toast.success("Pedido atendido. A pessoa será avisada pelo WhatsApp.");
        onRespondido();
        return;
      }
      if (r.situacao === "aberto") setContato(r.contato);
      else toast.success("Dado corrigido. O pedido continua aberto.");
      await carregar();
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e, "Não foi possível registrar. Tente de novo."));
    }
    setEnviando(false);
  }

  return (
    <Dialog open onOpenChange={(v) => !v && !enviando && onFechar()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Corrigir pelo pedido</DialogTitle>
          <DialogDescription>
            Você vê só o que a pessoa marcou. Confira a identidade antes de corrigir.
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
              {pedido.falta_conferir && (
                <label className="flex min-h-11 items-center gap-2">
                  <input
                    type="checkbox"
                    className="h-5 w-5 shrink-0"
                    checked={viDocumento}
                    disabled={enviando}
                    onChange={(e) => setViDocumento(e.target.checked)}
                  />
                  {VI_O_DOCUMENTO}
                </label>
              )}
              {pedido.gestao_mudou_depois && (
                <div className="space-y-2">
                  <p id="gestao-mudou-correcao" className="font-medium">
                    A gestão mudou ou foi bloqueada depois deste pedido. Sua justificativa fica
                    registrada.
                  </p>
                  <Label htmlFor="justificativa-da-correcao">
                    Por que a plataforma está corrigindo (de 10 a 500 caracteres)
                  </Label>
                  <Textarea
                    id="justificativa-da-correcao"
                    value={justificativa}
                    maxLength={500}
                    onChange={(e) => setJustificativa(e.target.value)}
                    aria-describedby="gestao-mudou-correcao"
                    aria-invalid={justificativa.length > 0 && !valido(justificativa)}
                  />
                </div>
              )}
              <ul className="space-y-3">
                {pedido.campos.map((item) => (
                  <li key={item.campo} className="space-y-2 rounded-md border border-border p-3">
                    <p className="font-medium">{nomeDoCampo(item.campo)}</p>
                    {item.situacao === "pode" ? (
                      <>
                        <p className="[overflow-wrap:anywhere]">
                          {item.campo === "email"
                            ? `Hoje: ${mostrar(item.hoje)}. A pessoa pediu para corrigir: o e-mail será retirado.`
                            : `Hoje: ${mostrar(item.hoje)}. A pessoa pediu: ${mostrar(item.pedido)}.`}
                        </p>
                        <Button
                          type="button"
                          className="min-h-11 w-full sm:w-auto"
                          disabled={!pronto || enviando}
                          aria-label={`Corrigir este dado: ${nomeDoCampo(item.campo)}`}
                          onClick={() => void agir(item.campo)}
                        >
                          Corrigir este dado
                        </Button>
                      </>
                    ) : (
                      <p className="text-muted-foreground">{explicacao(item)}</p>
                    )}
                  </li>
                ))}
              </ul>
              {contato ? (
                <p role="status" className="font-medium">
                  A pessoa será avisada de que o pedido continua aberto. Contato de {contato.nome}:{" "}
                  {contato.whatsapp || contato.telefone || "sem telefone cadastrado"}.
                </p>
              ) : (
                pedido.campos.some((i) => i.situacao !== "pode" && i.situacao !== "corrigido") && (
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11 w-full sm:w-auto"
                    disabled={enviando}
                    onClick={() => void agir()}
                  >
                    Pedir contato ao estabelecimento
                  </Button>
                )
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
            onClick={onRespondido}
          >
            Voltar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
