/**
 * Plataforma (super_admin): pedidos LGPD abertos em todas as lojas, com idade,
 * atrasado (10 dias ou mais, ainda no prazo) e vencido (o prazo de 15 dias
 * passou; o vencido não conta como atrasado). Sem dado da
 * ficha: a resposta é da loja (controladora); a plataforma cobra a loja.
 * Abaixo, os prazos de retenção da LGPD (F4), que só a dona aprova, e apagar um
 * e-mail da newsletter a pedido.
 */
import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ApagarDaNewsletter } from "@/components/platform/apagar-da-newsletter";
import { AvisosSemEntrega } from "@/components/platform/avisos-sem-entrega";
import { CorrigirPelaPlataforma } from "@/components/platform/corrigir-pela-plataforma";
import { FaltaApagarFora } from "@/components/platform/falta-apagar-fora";
import { PrazosDeRetencao } from "@/components/platform/prazos-de-retencao";
import {
  ResponderPedidoLgpd,
  type AcaoDaPlataforma,
} from "@/components/platform/responder-pedido-lgpd";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { etiquetaDoTipo } from "@/lib/lgpd/correcao";
import { dataCurta } from "@/lib/lgpd/datas";
import {
  listarPedidosLgpdPlataforma,
  type PedidosNaPlataforma,
} from "@/lib/lgpd/pedidos.functions";

export const Route = createFileRoute("/_authenticated/platform/pedidos-lgpd")({
  component: PlatformPedidosLgpdPage,
});

type Estado =
  | { tipo: "carregando" }
  | { tipo: "erro"; mensagem: string }
  | ({ tipo: "pronto" } & PedidosNaPlataforma);

function PlatformPedidosLgpdPage() {
  const listar = useServerFn(listarPedidosLgpdPlataforma);
  const [estado, setEstado] = useState<Estado>({ tipo: "carregando" });
  const [respondendo, setRespondendo] = useState<{ id: string; acao: AcaoDaPlataforma } | null>(
    null,
  );
  const [corrigindo, setCorrigindo] = useState<string | null>(null);
  const [versao, setVersao] = useState(0);

  const carregar = useCallback(async () => {
    setEstado({ tipo: "carregando" });
    try {
      setEstado({ tipo: "pronto", ...(await listar()) });
    } catch (e) {
      // erro de leitura não é fila vazia: o prazo de 15 dias continua correndo
      setEstado({
        tipo: "erro",
        mensagem: mensagemDeErroParaTela(e, "Não foi possível carregar."),
      });
    }
  }, [listar]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  const aoResponder = useCallback(() => {
    setRespondendo(null);
    setCorrigindo(null);
    setVersao((v) => v + 1);
    void carregar();
  }, [carregar]);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-semibold">Pedidos LGPD dos estabelecimentos</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Pedidos abertos dos clientes para os estabelecimentos apagarem ou corrigirem os dados.
          Prazo de resposta do Brizu: 15 dias. Os atrasados e vencidos pedem contato com o
          estabelecimento.
        </p>
      </div>
      <div aria-live="polite">
        {estado.tipo === "carregando" && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Carregando…
          </p>
        )}
        {estado.tipo === "erro" && (
          <Card className="space-y-2 p-5 text-sm">
            <p className="text-destructive">{estado.mensagem}</p>
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => void carregar()}
            >
              Tentar de novo
            </Button>
          </Card>
        )}
        {estado.tipo === "pronto" && (
          <div className="space-y-3">
            <p className="text-sm">
              {estado.abertos} abertos · {estado.atrasados} atrasados · {estado.vencidos} vencidos
              {estado.abertos > estado.pedidos.length &&
                ` · mostrando os ${estado.pedidos.length} mais antigos`}
            </p>
            {estado.pedidos.length === 0 ? (
              <Card className="p-5 text-sm text-muted-foreground">Nenhum pedido aberto.</Card>
            ) : (
              <ul className="space-y-2">
                {estado.pedidos.map((p) => (
                  <li key={p.id}>
                    <Card className="flex flex-wrap items-center justify-between gap-2 p-4">
                      <div>
                        <p className="font-medium">{p.loja}</p>
                        <p className="text-xs">{etiquetaDoTipo(p.tipo)}</p>
                        <p className="text-xs text-muted-foreground">
                          Pedido em {dataCurta(p.pedido_em)} · prazo {dataCurta(p.prazo_em)} ·{" "}
                          {p.idade_dias} {p.idade_dias === 1 ? "dia" : "dias"}
                          {p.origem === "conta_excluida" && " · aberto ao excluir a conta"}
                        </p>
                        {p.vencido && (
                          <p className="text-xs text-muted-foreground">
                            {p.ultimo_aviso_em
                              ? `Último aviso em ${dataCurta(p.ultimo_aviso_em).slice(0, 5)}`
                              : "Nenhum aviso foi entregue"}
                          </p>
                        )}
                      </div>
                      {p.vencido ? (
                        <Badge variant="destructive">Prazo vencido</Badge>
                      ) : p.atrasado ? (
                        <Badge>Atrasado</Badge>
                      ) : (
                        <Badge variant="secondary">No prazo</Badge>
                      )}
                      {p.sem_gestao && (
                        <div className="w-full space-y-2 border-t pt-3">
                          <Badge variant="outline">Sem ninguém para responder</Badge>
                          <p className="text-sm text-muted-foreground">
                            Ninguém da gestão deste estabelecimento consegue entrar. Você pode
                            responder no lugar dele.
                          </p>
                          <div className="flex flex-col gap-2 sm:flex-row">
                            {p.tipo === "exclusao_na_loja" && (
                              <Button
                                type="button"
                                className="min-h-11 w-full sm:w-auto"
                                onClick={() => setRespondendo({ id: p.id, acao: "apagar" })}
                              >
                                Apagar os dados
                              </Button>
                            )}
                            {p.tipo === "correcao" && (
                              <Button
                                type="button"
                                className="min-h-11 w-full sm:w-auto"
                                onClick={() => setCorrigindo(p.id)}
                              >
                                Ver o que foi pedido
                              </Button>
                            )}
                            <Button
                              type="button"
                              variant="outline"
                              className="min-h-11 w-full sm:w-auto"
                              onClick={() => setRespondendo({ id: p.id, acao: "recusar" })}
                            >
                              Recusar o pedido
                            </Button>
                          </div>
                        </div>
                      )}
                    </Card>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
      {respondendo && (
        <ResponderPedidoLgpd
          pedidoId={respondendo.id}
          acao={respondendo.acao}
          onFechar={() => setRespondendo(null)}
          onRespondido={aoResponder}
        />
      )}
      {corrigindo && (
        <CorrigirPelaPlataforma
          pedidoId={corrigindo}
          onFechar={() => setCorrigindo(null)}
          onRespondido={aoResponder}
        />
      )}
      <AvisosSemEntrega versao={versao} />
      <FaltaApagarFora />
      <PrazosDeRetencao />
      <ApagarDaNewsletter />
    </div>
  );
}
