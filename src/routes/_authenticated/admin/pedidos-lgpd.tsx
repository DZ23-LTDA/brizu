/**
 * Painel da loja: pedidos dos clientes para apagar ou corrigir os dados (LGPD art. 18,
 * VI e III), com o prazo de 15 dias. Só dona, admin e gerente (a função do banco
 * confere a gestão da loja). A loja atende anonimizando a ficha (irreversível:
 * confirma digitando a palavra) ou recusa com motivo.
 */
import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { AvisoPrazoIndisponivel } from "@/components/conta/aviso-prazo-indisponivel";
import { ComoConferiu } from "@/components/lgpd/como-conferiu";
import { CorrigirPeloPedido } from "@/components/lgpd/corrigir-pelo-pedido";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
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
import { useActiveShop } from "@/hooks/use-active-shop";
import type { Conferencia } from "@/lib/lgpd/conferencia";
import { camposEmTexto, etiquetaDoTipo } from "@/lib/lgpd/correcao";
import {
  AVISE_A_PESSOA,
  ficaNaAnonimizacao,
  linhaDoPedido,
  ORIGEM_BALCAO,
  ORIGEM_CONTA_EXCLUIDA,
  ORIGEM_TELEFONE,
  outrasPessoasDoPedido,
  respostaDaPlataforma,
  ROTULO,
  SAI_NA_ANONIMIZACAO,
  type PrazoLido,
} from "@/lib/lgpd/textos-dos-pedidos";
import {
  anonimizarFichaLgpd,
  listarPedidosLgpdDaLoja,
  PALAVRA_DE_CONFIRMACAO,
  recusarPedidoLgpd,
  SEM_PERMISSAO,
  type PedidoDaLoja,
} from "@/lib/lgpd/pedidos.functions";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { prazoDosRegistrosTecnicos } from "@/lib/lgpd/prazos.functions";
import { hojeNaLoja, relogioDaLoja } from "@/lib/shop-clock";

export const Route = createFileRoute("/_authenticated/admin/pedidos-lgpd")({
  component: PedidosLgpdPage,
});

const LINHA_DA_ORIGEM: Record<PedidoDaLoja["origem"], string | null> = {
  titular: null,
  conta_excluida: ORIGEM_CONTA_EXCLUIDA,
  balcao: ORIGEM_BALCAO,
  telefone: ORIGEM_TELEFONE,
};
/** Só quem pediu pelo app vê a resposta nele. */
const semApp = (p: PedidoDaLoja | null) => p !== null && p.origem !== "titular";

type Estado =
  | { tipo: "carregando" }
  | { tipo: "erro" }
  | { tipo: "sem_permissao" }
  | { tipo: "sem_loja" }
  | {
      tipo: "pronto";
      total: number;
      pedidos: PedidoDaLoja[];
      mesesDosRegistros: PrazoLido;
    };

function PedidosLgpdPage() {
  const { shop } = useActiveShop({ kind: "admin" });
  const listar = useServerFn(listarPedidosLgpdDaLoja);
  const prazo = useServerFn(prazoDosRegistrosTecnicos);
  const recusar = useServerFn(recusarPedidoLgpd);
  const anonimizar = useServerFn(anonimizarFichaLgpd);
  const [estado, setEstado] = useState<Estado>({ tipo: "carregando" });
  const [recusando, setRecusando] = useState<PedidoDaLoja | null>(null);
  const [motivo, setMotivo] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [anonimizando, setAnonimizando] = useState<PedidoDaLoja | null>(null);
  const [corrigindo, setCorrigindo] = useState<PedidoDaLoja | null>(null);
  const [palavra, setPalavra] = useState("");
  const [conferencia, setConferencia] = useState<Conferencia | null>(null);
  const [lendoPrazo, setLendoPrazo] = useState(false);

  // tenta ler só o prazo de novo, sem recarregar a fila
  async function lerPrazoDeNovo() {
    setLendoPrazo(true);
    const mesesDosRegistros = await prazo().catch((): PrazoLido => "indisponivel");
    setEstado((e) => (e.tipo === "pronto" ? { ...e, mesesDosRegistros } : e));
    setLendoPrazo(false);
  }

  const carregar = useCallback(
    async (shopId: string, cancelado: () => boolean = () => false) => {
      setEstado({ tipo: "carregando" });
      try {
        // sem o prazo, a fila (prazo legal de 15 dias) continua na tela; só o texto fica sem número
        const [r, mesesDosRegistros] = await Promise.all([
          listar({ data: { shopId } }),
          prazo().catch((): PrazoLido => "indisponivel"),
        ]);
        if (!cancelado())
          setEstado({ tipo: "pronto", total: r.total, pedidos: r.pedidos, mesesDosRegistros });
      } catch (e) {
        if (cancelado()) return;
        setEstado({ tipo: (e as Error).message === SEM_PERMISSAO ? "sem_permissao" : "erro" });
      }
    },
    [listar, prazo],
  );

  const shopId = shop?.id ?? null;
  useEffect(() => {
    if (!shopId) {
      setEstado({ tipo: "sem_loja" });
      return;
    }
    let cancelado = false;
    void carregar(shopId, () => cancelado);
    return () => {
      cancelado = true;
    };
  }, [shopId, carregar]);

  const motivoValido = motivo.trim().length >= 10 && motivo.trim().length <= 500;

  async function confirmarRecusa() {
    if (!recusando || !shop || !motivoValido) return;
    setEnviando(true);
    try {
      const situacao = await recusar({ data: { pedidoId: recusando.id, motivo: motivo.trim() } });
      // outra pessoa pode ter respondido, ou o cliente cancelado, entre a tela abrir e o clique
      if (situacao === "recusado")
        toast.success(
          semApp(recusando) ? AVISE_A_PESSOA : "Recusa registrada. O cliente vê o motivo no app.",
        );
      else
        toast.info(
          "Este pedido já tinha sido respondido ou cancelado; a recusa não foi registrada.",
        );
      setRecusando(null);
      setMotivo("");
      await carregar(shop.id);
    } catch (e) {
      toast.error(
        mensagemDeErroParaTela(e, "Não foi possível registrar a resposta. Tente de novo."),
      );
    } finally {
      setEnviando(false);
    }
  }

  const aoCorrigir = useCallback(
    (situacao: "atendido" | "ja_respondido") => {
      if (situacao === "atendido") toast.success(AVISE_A_PESSOA);
      else toast.info("Este pedido já tinha sido respondido ou cancelado; nada foi feito agora.");
      setCorrigindo(null);
      if (shopId) void carregar(shopId);
    },
    [carregar, shopId],
  );

  const palavraCerta = palavra.trim() === PALAVRA_DE_CONFIRMACAO;
  const daPagina = anonimizando?.origem === "telefone";
  const podeApagar = palavraCerta && (!daPagina || conferencia !== null);

  async function confirmarAnonimizacao() {
    if (!anonimizando || !shop || !podeApagar) return;
    setEnviando(true);
    try {
      const situacao = await anonimizar({
        data: {
          pedidoId: anonimizando.id,
          confirmacao: PALAVRA_DE_CONFIRMACAO,
          ...(daPagina && conferencia ? { conferencia } : {}),
        },
      });
      if (situacao === "anonimizado")
        toast.success(
          semApp(anonimizando)
            ? AVISE_A_PESSOA
            : "Dados apagados. O cliente vê no app que o pedido foi atendido.",
        );
      else if (situacao === "aparelho_sem_confirmacao")
        toast.error(
          "Nada foi apagado. O aparelho que fez este pedido não está mais confirmado, e o cadastro pode ser de outra pessoa. Confirme quem é o cliente e peça um pedido novo, ou recuse este.",
        );
      else toast.info("Este pedido já tinha sido respondido ou cancelado; nada foi apagado agora.");
      setAnonimizando(null);
      setPalavra("");
      await carregar(shop.id);
    } catch (e) {
      toast.error(
        mensagemDeErroParaTela(e, "Não foi possível registrar a resposta. Tente de novo."),
      );
    } finally {
      setEnviando(false);
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4">
      <div>
        <h1 className="text-2xl font-semibold">Pedidos LGPD</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Pedidos dos seus clientes para apagar ou corrigir os dados que o estabelecimento guarda
          sobre eles. No Brizu, o estabelecimento tem 15 dias para responder: faça o que a pessoa
          pediu ou, se não puder (por exemplo, por um processo), recuse explicando o motivo. Quem
          pediu pelo app vê a resposta nele.
        </p>
      </div>
      <div aria-live="polite">
        {estado.tipo === "carregando" && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Carregando pedidos…
          </p>
        )}
        {estado.tipo === "sem_loja" && (
          <Card className="p-5 text-sm text-muted-foreground">
            Escolha um estabelecimento para ver os pedidos LGPD dele.
          </Card>
        )}
        {estado.tipo === "sem_permissao" && (
          <Card className="p-5 text-sm text-muted-foreground">
            Só a dona, o admin ou o gerente do estabelecimento veem os pedidos LGPD.
          </Card>
        )}
        {estado.tipo === "erro" && (
          <Card className="space-y-2 p-5 text-sm">
            <p className="text-destructive">Não conseguimos carregar os pedidos agora.</p>
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => shop && void carregar(shop.id)}
            >
              Tentar de novo
            </Button>
          </Card>
        )}
        {estado.tipo === "pronto" &&
          estado.mesesDosRegistros === "indisponivel" &&
          estado.pedidos.some((p) => p.situacao === "aberto") && (
            <div className="mb-2">
              <AvisoPrazoIndisponivel
                onTentar={() => void lerPrazoDeNovo()}
                tentando={lendoPrazo}
              />
            </div>
          )}
        {estado.tipo === "pronto" && estado.pedidos.length === 0 && (
          <Card className="p-5 text-sm text-muted-foreground">Nenhum pedido até agora.</Card>
        )}
        {estado.tipo === "pronto" && estado.total > estado.pedidos.length && (
          <p className="mb-2 text-xs text-muted-foreground">
            Mostrando {estado.pedidos.length} de {estado.total} pedidos (os abertos primeiro).
          </p>
        )}
        {estado.tipo === "pronto" && estado.pedidos.length > 0 && (
          <ul className="space-y-3">
            {estado.pedidos.map((p) => (
              <li key={p.id}>
                <Card className="space-y-2 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-medium">{p.cliente ?? "Cliente sem cadastro"}</p>
                    <div className="flex flex-wrap gap-2">
                      <Badge variant="outline">{etiquetaDoTipo(p.tipo)}</Badge>
                      <Badge variant={p.situacao === "aberto" ? "default" : "secondary"}>
                        {ROTULO[p.situacao]}
                      </Badge>
                    </div>
                  </div>
                  <p className="text-sm text-muted-foreground">{linhaDoPedido(p)}</p>
                  {p.campos && (
                    <p className="text-sm">A pessoa marcou: {camposEmTexto(p.campos)}.</p>
                  )}
                  {LINHA_DA_ORIGEM[p.origem] && (
                    <p className="text-xs text-muted-foreground">{LINHA_DA_ORIGEM[p.origem]}</p>
                  )}
                  {respostaDaPlataforma(p) && (
                    <p className="text-xs font-medium [overflow-wrap:anywhere]">
                      {respostaDaPlataforma(p)}
                    </p>
                  )}
                  {p.situacao === "aberto" &&
                    p.tipo === "exclusao_na_loja" &&
                    outrasPessoasDoPedido(p).map((t) => (
                      <p key={t} className="text-xs font-medium">
                        {t}
                      </p>
                    ))}
                  {p.situacao === "aberto" && (
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <Button
                        type="button"
                        className="min-h-11 w-full sm:w-auto"
                        onClick={() => {
                          if (p.tipo === "correcao") return setCorrigindo(p);
                          setPalavra("");
                          setConferencia(p.conferencia);
                          setAnonimizando(p);
                        }}
                      >
                        {p.tipo === "correcao" ? "Corrigir os dados" : "Apagar os dados"}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-11 w-full sm:w-auto"
                        onClick={() => {
                          setMotivo("");
                          setRecusando(p);
                        }}
                      >
                        Recusar com motivo
                      </Button>
                    </div>
                  )}
                </Card>
              </li>
            ))}
          </ul>
        )}
      </div>
      {corrigindo && (
        <CorrigirPeloPedido
          pedido={corrigindo}
          anoAtual={Number(hojeNaLoja(new Date(), relogioDaLoja(shop)).slice(0, 4))}
          onFechar={() => setCorrigindo(null)}
          onRespondido={aoCorrigir}
        />
      )}
      <Dialog
        open={anonimizando !== null}
        onOpenChange={(v) => !v && !enviando && setAnonimizando(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Apagar os dados de {anonimizando?.cliente ?? "cliente"}</DialogTitle>
            <DialogDescription>
              Isto não pode ser desfeito. A ficha passa a se chamar “Cliente removido”.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <div>
              <p className="font-medium">Some de vez</p>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-muted-foreground">
                {SAI_NA_ANONIMIZACAO.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
            </div>
            <div>
              <p className="font-medium">Fica, sem identificar a pessoa</p>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-muted-foreground">
                {ficaNaAnonimizacao(
                  estado.tipo === "pronto" ? estado.mesesDosRegistros : "indisponivel",
                ).map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
            </div>
            <p className="text-muted-foreground">
              Se o estabelecimento sincroniza clientes com o Google Contatos, o contato entra na
              fila para ser apagado lá também. Ele ainda fica na lixeira do Google até ser
              esvaziada.
            </p>
            {anonimizando &&
              outrasPessoasDoPedido(anonimizando).map((t) => (
                <p key={t} className="font-medium">
                  {t}
                </p>
              ))}
            {daPagina && (
              <ComoConferiu
                valor={conferencia}
                onMudar={setConferencia}
                exigePresenca
                disabled={enviando}
              />
            )}
            <div className="space-y-2">
              <Label htmlFor="palavra-anonimizar">
                Para confirmar, digite {PALAVRA_DE_CONFIRMACAO}
              </Label>
              <Input
                id="palavra-anonimizar"
                value={palavra}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                onChange={(e) => setPalavra(e.target.value)}
                aria-invalid={palavra.length > 0 && !palavraCerta}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={enviando}
              onClick={() => setAnonimizando(null)}
            >
              Voltar
            </Button>
            <Button
              type="button"
              variant="destructive"
              className="min-h-11"
              disabled={!podeApagar || enviando}
              aria-busy={enviando}
              onClick={() => void confirmarAnonimizacao()}
            >
              Apagar os dados
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={recusando !== null} onOpenChange={(v) => !v && !enviando && setRecusando(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Recusar o pedido de {recusando?.cliente ?? "cliente"}</DialogTitle>
            <DialogDescription>
              {recusando?.tipo === "correcao"
                ? "Explique por que o estabelecimento não vai corrigir."
                : "Explique por que o estabelecimento precisa manter os dados."}
              {!semApp(recusando) && " O cliente vê este texto no app."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="motivo-recusa">Motivo (de 10 a 500 caracteres)</Label>
            <Textarea
              id="motivo-recusa"
              value={motivo}
              maxLength={500}
              onChange={(e) => setMotivo(e.target.value)}
              aria-invalid={motivo.length > 0 && !motivoValido}
            />
            <p className="text-xs text-muted-foreground">{motivo.trim().length}/500</p>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={enviando}
              onClick={() => setRecusando(null)}
            >
              Voltar
            </Button>
            <Button
              type="button"
              className="min-h-11"
              disabled={!motivoValido || enviando}
              aria-busy={enviando}
              onClick={() => void confirmarRecusa()}
            >
              Registrar recusa
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
