/**
 * "Seus dados nas lojas" (LGPD art. 18, VI): para cada loja onde a pessoa tem
 * ficha, pedir que a loja apague os dados dela, acompanhar o prazo (15 dias) e
 * a resposta. A loja atende apagando os dados (a ficha vira "Cliente
 * removido") ou recusa com motivo, que a pessoa vê aqui.
 */
import { useServerFn } from "@tanstack/react-start";
import { useCallback, useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { AvisoPrazoIndisponivel } from "@/components/conta/aviso-prazo-indisponivel";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  cancelarPedidoLgpd,
  meusPedidosLgpd,
  pedirExclusaoNaLoja,
  type LojaDoTitular,
  type PedidoResumo,
} from "@/lib/lgpd/pedidos.functions";
import { COMO_CONFIRMAR } from "@/lib/conta/pedido-do-numero";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { dataCurta } from "@/lib/lgpd/datas";
import { prazoDosRegistrosTecnicos } from "@/lib/lgpd/prazos.functions";
import { textoDoPedido, type PrazoLido } from "@/lib/lgpd/textos-dos-pedidos";

type Estado =
  | { tipo: "carregando" }
  | { tipo: "erro" }
  | { tipo: "pronto"; lojas: LojaDoTitular[]; mesesDosRegistros: PrazoLido };

/** Chave estável da linha: a ficha ou, sem ficha, o nome da loja. */
function chave(loja: LojaDoTitular): string {
  return loja.ficha_id ?? `sem-cadastro:${loja.loja}:${loja.pedidos[0]?.id ?? ""}`;
}

export function CartaoDadosNasLojas() {
  const meus = useServerFn(meusPedidosLgpd);
  const prazo = useServerFn(prazoDosRegistrosTecnicos);
  const pedir = useServerFn(pedirExclusaoNaLoja);
  const cancelar = useServerFn(cancelarPedidoLgpd);
  const [estado, setEstado] = useState<Estado>({ tipo: "carregando" });
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [confirmar, setConfirmar] = useState<LojaDoTitular | null>(null);
  const [lendoPrazo, setLendoPrazo] = useState(false);
  const [semAparelho, setSemAparelho] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    setEstado({ tipo: "carregando" });
    try {
      // o prazo só entra no texto do pedido atendido: se a leitura dele falhar, os pedidos
      // continuam na tela e o texto não promete número
      const [lojas, mesesDosRegistros] = await Promise.all([
        meus(),
        prazo().catch((): PrazoLido => "indisponivel"),
      ]);
      setEstado({ tipo: "pronto", lojas, mesesDosRegistros });
    } catch {
      setEstado({ tipo: "erro" });
    }
  }, [meus, prazo]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  // tenta ler só o prazo de novo, sem recarregar os pedidos
  async function lerPrazoDeNovo() {
    setLendoPrazo(true);
    const mesesDosRegistros = await prazo().catch((): PrazoLido => "indisponivel");
    setEstado((e) => (e.tipo === "pronto" ? { ...e, mesesDosRegistros } : e));
    setLendoPrazo(false);
  }

  async function enviarPedido(loja: LojaDoTitular) {
    setConfirmar(null);
    if (!loja.ficha_id) return;
    setOcupado(chave(loja));
    setSemAparelho(null);
    try {
      const r = await pedir({ data: { fichaId: loja.ficha_id } });
      if (r.resultado === "confirme_o_aparelho") {
        setSemAparelho(chave(loja));
        return;
      }
      if (r.resultado === "limite") {
        toast.error("Você fez muitos pedidos hoje. Tente de novo amanhã.");
      } else if (r.resultado === "ja_aberto") {
        toast.info(`Já existe um pedido aberto para o seu cadastro em ${loja.loja}.`);
      } else {
        toast.success(
          `Pedido enviado a ${loja.loja}. O estabelecimento tem até ${dataCurta(r.prazoEm)} para responder.`,
        );
      }
      await carregar();
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e, "Não foi possível concluir o pedido. Tente de novo."));
    } finally {
      setOcupado(null);
    }
  }

  async function desistir(loja: LojaDoTitular, pedido: PedidoResumo) {
    setOcupado(chave(loja));
    try {
      const situacao = await cancelar({ data: { pedidoId: pedido.id } });
      // a loja pode ter respondido, ou a ficha mudado, entre a tela abrir e o clique
      if (situacao === "cancelado") toast.success("Pedido cancelado.");
      else if (situacao === "encerrado")
        toast.info(
          "Este pedido já estava encerrado: seu cadastro neste estabelecimento foi apagado ou passou a outra conta.",
        );
      else toast.info("O estabelecimento já tinha respondido a este pedido.");
      await carregar();
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e, "Não foi possível concluir o pedido. Tente de novo."));
    } finally {
      setOcupado(null);
    }
  }

  return (
    <Card className="space-y-3 p-5">
      <div>
        <h2 className="font-semibold">Seus dados nas lojas</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Cada estabelecimento guarda o seu cadastro com ele. Você pode pedir a um estabelecimento
          que apague seus dados. No Brizu, o estabelecimento tem 15 dias para responder: apagar ou
          explicar o que precisa manter (por exemplo, registros de venda que a lei obriga a
          guardar).
        </p>
      </div>
      <div aria-live="polite" className="text-sm">
        {estado.tipo === "carregando" && (
          <p className="flex items-center gap-2 text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Carregando seus
            estabelecimentos…
          </p>
        )}
        {estado.tipo === "erro" && (
          <div className="space-y-2">
            <p className="text-destructive">
              Não conseguimos carregar seus estabelecimentos agora.
            </p>
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => void carregar()}
            >
              Carregar de novo
            </Button>
          </div>
        )}
        {estado.tipo === "pronto" && estado.lojas.length === 0 && (
          <p className="text-muted-foreground">
            Você ainda não tem cadastro em nenhum estabelecimento.
          </p>
        )}
        {estado.tipo === "pronto" &&
          estado.mesesDosRegistros === "indisponivel" &&
          estado.lojas.some((l) => l.pedidos.some((p) => p.situacao === "anonimizado")) && (
            <AvisoPrazoIndisponivel onTentar={() => void lerPrazoDeNovo()} tentando={lendoPrazo} />
          )}
        {estado.tipo === "pronto" && estado.lojas.length > 0 && (
          <ul className="divide-y">
            {estado.lojas.map((loja) => {
              const [atual, ...anteriores] = loja.pedidos;
              const aberto = atual?.situacao === "aberto";
              const apagado = atual?.situacao === "anonimizado";
              const esta = ocupado === chave(loja);
              return (
                <li key={chave(loja)} className="space-y-2 py-3">
                  <p className="font-medium">{loja.loja}</p>
                  {loja.sem_cadastro && (
                    <p className="text-xs text-muted-foreground">
                      Seu cadastro neste estabelecimento não existe mais no Brizu.
                    </p>
                  )}
                  {atual && (
                    <p className="text-xs text-muted-foreground">
                      {textoDoPedido(atual, estado.mesesDosRegistros, undefined, loja.sem_cadastro)}
                    </p>
                  )}
                  {anteriores.length > 0 && (
                    <details className="text-xs text-muted-foreground">
                      <summary className="cursor-pointer">
                        Pedidos anteriores ({anteriores.length})
                      </summary>
                      <ul className="mt-1 space-y-1">
                        {anteriores.map((p) => (
                          <li key={p.id} className="space-y-1">
                            <span>
                              {textoDoPedido(
                                p,
                                estado.mesesDosRegistros,
                                undefined,
                                loja.sem_cadastro,
                              )}
                            </span>
                            {/* só sem ficha pode haver mais de um aberto (lojas homônimas) */}
                            {p.situacao === "aberto" && (
                              <Button
                                type="button"
                                variant="outline"
                                className="min-h-11 w-full sm:w-auto"
                                disabled={esta}
                                onClick={() => void desistir(loja, p)}
                              >
                                Cancelar este pedido
                              </Button>
                            )}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                  {aberto && (
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11 w-full sm:w-auto"
                      disabled={esta}
                      aria-busy={esta}
                      onClick={() => atual && void desistir(loja, atual)}
                    >
                      Cancelar pedido
                    </Button>
                  )}
                  {!aberto && !apagado && !loja.sem_cadastro && (
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11 w-full sm:w-auto"
                      disabled={esta}
                      aria-busy={esta}
                      aria-label={`Pedir para apagar meus dados em ${loja.loja}`}
                      onClick={() => setConfirmar(loja)}
                    >
                      Pedir para apagar meus dados
                    </Button>
                  )}
                  {semAparelho === chave(loja) && (
                    <p role="alert">
                      Confirme este aparelho para pedir a exclusão. {COMO_CONFIRMAR} Não consegue?{" "}
                      <Link to="/contato" className="underline">
                        Fale com o Brizu
                      </Link>
                      .
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <AlertDialog open={confirmar !== null} onOpenChange={(v) => !v && setConfirmar(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Pedir a {confirmar?.loja} que apague seus dados?</AlertDialogTitle>
            <AlertDialogDescription>
              O estabelecimento recebe o pedido e, no Brizu, tem 15 dias para responder. Ele pode
              manter o que a lei obriga a guardar, como registros de venda. Você acompanha a
              resposta aqui e pode cancelar o pedido enquanto ele estiver aberto.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-11">Voltar</AlertDialogCancel>
            <AlertDialogAction
              className="min-h-11"
              onClick={() => confirmar && void enviarPedido(confirmar)}
            >
              Enviar pedido
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
