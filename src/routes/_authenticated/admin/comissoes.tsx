import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, CheckCheck, Percent } from "lucide-react";
import { toast } from "sonner";

import { useActiveShop } from "@/hooks/use-active-shop";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { ChaveDoPacote } from "@/components/comissoes/chave-do-pacote";
import { FimDaLista } from "@/components/comissoes/fim-da-lista";
import { PagarComissoes } from "@/components/comissoes/pagar-comissoes";
import { PagoNoMes } from "@/components/comissoes/pago-no-mes";
import { OrigemDaComissao } from "@/components/comissoes/origem-da-comissao";
import { GorjetasAEntregar } from "@/components/gorjetas/gorjetas-a-entregar";
import { HistoricoDaComissao, ResponderComissao } from "@/components/comissoes/questionamento";
import { SemComissaoDoEstabelecimento } from "@/components/comissoes/sem-comissao";
import { ServicosSemQuemFez } from "@/components/comissoes/servicos-sem-quem-fez";
import { ServicoDevolvido } from "@/components/comissoes/servico-devolvido";
import { usePaginasDeComissoes } from "@/components/comissoes/use-paginas-de-comissoes";
import { AdiantamentosDaEquipe } from "@/components/adiantamentos/adiantamentos-da-equipe";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatCents } from "@/lib/comum/format";
import { relogioDaLoja } from "@/lib/shop-clock";
import {
  lerResumoDasComissoes,
  type FiltroDeComissoes,
  type Comissao,
  type ResumoDasComissoes,
  type ResumoDoProfissional,
} from "@/lib/financeiro/comissoes";
import {
  lerComissoesPagas,
  pagarComissoes,
  type ComissoesPagas,
  type PagamentoDeComissoes,
} from "@/lib/financeiro/pagar-comissoes";
import {
  lerAdiantamentosDaEquipe,
  type AdiantamentosDoProfissional,
} from "@/lib/financeiro/adiantamentos";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

export const Route = createFileRoute("/_authenticated/admin/comissoes")({
  component: ComissoesPage,
});

/** As três abas: título, quantas há e o que dizer sem nenhuma. */
const ABAS = [
  { filtro: "pending", titulo: "Pendentes", quantas: "pendentes", vazia: "Sem pendências." },
  { filtro: "paid", titulo: "Pagas", quantas: "pagas", vazia: "Nenhuma paga." },
  {
    filtro: "questioned",
    titulo: "Questionadas",
    quantas: "questionadas",
    vazia: "Nenhuma à espera de resposta.",
  },
] as const;

type Carga = {
  loja: string;
  versao: number;
  resumo: ResumoDasComissoes | null;
  /** nulo: não foi possível ler; pagar continua possível, sem desconto */
  adiantamentos: AdiantamentosDoProfissional[] | null;
  pagas: ComissoesPagas | null;
};
/** A janela de pagar, da loja que a abriu. `tirar`: só na comissão avulsa, para as páginas abertas ficarem. */
type APagar = { loja: string; pagamento: PagamentoDeComissoes; tirar?: () => void };
type Devolvida = { loja: string; nome: string; comissao: Comissao };

function ComissoesPage() {
  const doRamo = useTextoDoRamo();
  const { shop, loading: lendoLoja } = useActiveShop({ kind: "admin" });
  const loja = shop?.id ?? null;
  // o resumo fica junto da loja que o carregou: na troca A→B nada da A é exibido nem
  // clicável, nem no intervalo antes da carga da B (derivado no render)
  const [carga, setCarga] = useState<Carga | null>(null);
  // muda quando a lista de pendentes aberta deixa de valer (pagou tudo, ou uma foi recusada)
  const [recomeco, setRecomeco] = useState(0);
  const [aPagar, setAPagar] = useState<APagar | null>(null);
  const [devolvida, setDevolvida] = useState<Devolvida | null>(null);
  const atual = carga?.loja === loja ? carga : null;
  const resumo = atual?.resumo ?? null;

  // só a leitura mais recente grava, e só na loja em vigor AGORA: uma releitura pedida ao fim
  // de um pagamento que terminou depois da troca não traz a loja anterior de volta
  const geracao = useRef(0);
  const lojaAgora = useRef(loja);
  lojaAgora.current = loja;
  const reler = useCallback(async () => {
    if (!loja || loja !== lojaAgora.current) return;
    const versao = ++geracao.current;
    const [lido, adiantamentos, pagas] = await Promise.all([
      lerResumoDasComissoes(loja).catch((e) => {
        logger.error("Comissões: falha ao ler o resumo", resumoDoErro(e));
        return null;
      }),
      lerAdiantamentosDaEquipe(loja).catch((e) => {
        logger.error("Comissões: falha ao ler os adiantamentos", resumoDoErro(e));
        return null;
      }),
      lerComissoesPagas(loja).catch((e) => {
        logger.error("Comissões: falha ao ler o total pago", resumoDoErro(e));
        return null;
      }),
    ]);
    if (versao !== geracao.current || loja !== lojaAgora.current) return;
    setCarga({ loja, versao, resumo: lido, adiantamentos, pagas });
  }, [loja]);

  useEffect(() => {
    // a janela aberta era da loja anterior: voltar a ela não pode reabri-la sozinha
    setAPagar(null);
    setDevolvida(null);
    void reler();
  }, [reler]);

  /** Nulo quando não deu para ler os adiantamentos: paga sem desconto, e a tela já avisou. */
  const saldoDe = (profissional: string) =>
    atual?.adiantamentos
      ? (atual.adiantamentos.find((v) => v.profissional_id === profissional)?.saldo_cents ?? 0)
      : null;

  /** Devolve a frase quando dá para tentar de novo na mesma janela. */
  async function pagar(
    { loja: daLoja, pagamento, tirar }: APagar,
    escolha: Parameters<typeof pagarComissoes>[2],
  ): Promise<string | null> {
    const r = await pagarComissoes(daLoja, pagamento, escolha);
    if (r.situacao === "recusado") {
      // o pedido pode ter sido gravado sem a resposta chegar: a lista por trás da janela é relida
      setRecomeco((n) => n + 1);
      // a lista recomeçou: `tirar` era da anterior
      setAPagar((a) => (a?.pagamento === pagamento ? { ...a, tirar: undefined } : a));
      void reler();
      return r.aviso;
    }
    // terminou depois da troca de loja: a janela aberta agora é de outra
    if (daLoja === lojaAgora.current) setAPagar(null);
    if (r.situacao === "pago") toast.success("Pagamento registrado. A lista foi atualizada.");
    else toast.error(r.aviso);
    if (r.situacao === "pago" && tirar) tirar();
    else setRecomeco((n) => n + 1);
    await reler();
    return null;
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl md:text-3xl font-bold">Comissões</h1>
        <p className="text-sm text-muted-foreground">
          Comissões agrupadas por profissional. Total pendente:{" "}
          <span className="font-medium text-foreground">
            {resumo ? formatCents(resumo.pendente_centavos) : "—"}
          </span>
        </p>
      </div>

      {atual ? <PagoNoMes pagas={atual.pagas} onTentar={() => void reler()} /> : null}

      {loja && <ChaveDoPacote key={loja} loja={loja} />}
      {loja && (
        <SemComissaoDoEstabelecimento
          key={`sem-${loja}`}
          loja={loja}
          onMudou={() => {
            setRecomeco((n) => n + 1);
            void reler();
          }}
        />
      )}

      {loja && (
        <ServicosSemQuemFez
          key={`quem-fez-${loja}`}
          loja={loja}
          onMudou={() => {
            setRecomeco((n) => n + 1);
            void reler();
          }}
        />
      )}

      {atual && !atual.adiantamentos ? (
        <AvisoDeErro
          mensagem="Não deu para ler os adiantamentos. Se pagar agora, nenhum será descontado; o saldo fica para a próxima."
          principal
          onTentar={() => void reler()}
        />
      ) : null}

      {lendoLoja || (loja && !atual) ? (
        <div className="flex justify-center p-12">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : atual && !resumo ? (
        <AvisoDeErro
          mensagem="Não foi possível carregar as comissões."
          onTentar={() => {
            setCarga(null);
            void reler();
          }}
        />
      ) : !resumo || resumo.profissionais.length === 0 ? (
        <Card className="p-8 text-center text-sm text-muted-foreground">
          Nenhuma comissão registrada ainda.
        </Card>
      ) : (
        <div className="space-y-4">
          {resumo.profissionais.map((p) => (
            <Card key={p.id} className="p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Percent className="h-4 w-4 text-primary" />
                  <span className="font-semibold">{p.nome}</span>
                  <Badge variant="secondary">{p.pendentes} pendente(s)</Badge>
                  {p.questionadas > 0 && (
                    <Badge variant="outline">{p.questionadas} questionada(s)</Badge>
                  )}
                </div>
                <div className="flex items-center gap-3">
                  <div className="text-sm text-right">
                    <div className="text-muted-foreground text-xs">Pendente</div>
                    <div className="font-semibold">{formatCents(p.pendente_centavos)}</div>
                  </div>
                  <Button
                    size="sm"
                    onClick={() =>
                      setAPagar({
                        loja: atual!.loja,
                        pagamento: {
                          profissional: p.id,
                          nome: p.nome,
                          quantidade: p.pendentes,
                          total: p.pendente_centavos,
                          saldo: saldoDe(p.id),
                          ate: resumo.ate,
                          avisos: avisosDasPendentes(p, doRamo),
                        },
                      })
                    }
                    disabled={p.pendentes === 0}
                  >
                    <CheckCheck className="h-4 w-4 mr-1" />
                    Pagar tudo
                  </Button>
                </div>
              </div>

              <Tabs defaultValue="pending">
                <TabsList>
                  {ABAS.map((aba) => (
                    <TabsTrigger key={aba.filtro} value={aba.filtro}>
                      {aba.titulo} ({p[aba.quantas]})
                    </TabsTrigger>
                  ))}
                </TabsList>
                {ABAS.map(({ filtro, quantas, vazia }) => (
                  <TabsContent key={filtro} value={filtro} className="space-y-1">
                    {p[quantas] === 0 ? (
                      <p className="text-sm text-muted-foreground py-2">{vazia}</p>
                    ) : (
                      <ListaDoProfissional
                        // as pagas mudam a cada pagamento; as pendentes só recomeçam quando preciso
                        key={filtro === "paid" ? `v${atual!.versao}` : `r${recomeco}`}
                        loja={atual!.loja}
                        profissional={p.id}
                        filtro={filtro}
                        onDevolvido={(comissao) =>
                          setDevolvida({ loja: atual!.loja, nome: p.nome, comissao })
                        }
                        onPagar={(c, tirar) =>
                          setAPagar({
                            loja: atual!.loja,
                            pagamento: {
                              profissional: p.id,
                              nome: p.nome,
                              quantidade: 1,
                              total: c.centavos,
                              saldo: saldoDe(p.id),
                              comissoes: [c.id],
                            },
                            tirar,
                          })
                        }
                        onMudou={() => {
                          setRecomeco((n) => n + 1);
                          void reler();
                        }}
                      />
                    )}
                  </TabsContent>
                ))}
              </Tabs>
            </Card>
          ))}
        </div>
      )}
      {shop && atual?.adiantamentos ? (
        <AdiantamentosDaEquipe
          key={`adiantamentos-${shop.id}`}
          loja={shop.id}
          fuso={relogioDaLoja(shop)}
          equipe={atual.adiantamentos}
          onMudou={() => void reler()}
        />
      ) : null}
      {aPagar && aPagar.loja === loja ? (
        <PagarComissoes
          pagamento={aPagar.pagamento}
          aMao={atual?.pagas?.a_mao ?? null}
          temDevolvida={
            atual?.adiantamentos
              ?.find((v) => v.profissional_id === aPagar.pagamento.profissional)
              ?.adiantamentos.some(
                (v) => v.forma === "comissao" && !v.cancelado_em && v.baixado_cents < v.valor_cents,
              ) ?? false
          }
          onFechar={() => setAPagar(null)}
          onPagar={(escolha) => pagar(aPagar, escolha)}
        />
      ) : null}
      {devolvida && devolvida.loja === loja ? (
        <ServicoDevolvido
          key={devolvida.comissao.id}
          nome={devolvida.nome}
          comissao={devolvida.comissao}
          onFechar={() => setDevolvida(null)}
          onMudou={() => {
            setRecomeco((n) => n + 1);
            void reler();
          }}
        />
      ) : null}
      {shop ? <GorjetasAEntregar key={shop.id} loja={shop.id} fuso={relogioDaLoja(shop)} /> : null}
    </div>
  );
}

/** O que a dona precisa saber antes de pagar tudo. */
const avisosDasPendentes = (
  p: ResumoDoProfissional,
  doRamo: ReturnType<typeof useTextoDoRamo>,
): string =>
  avisoDasQuestionadas(p.pendentes_questionadas) +
  avisoDasDevolucoes(p.pendentes_com_devolucao, doRamo);

function avisoDasQuestionadas(quantas: number): string {
  if (quantas === 0) return "";
  return quantas === 1
    ? " 1 destas comissões está questionada e ainda sem resposta."
    : ` ${quantas} destas comissões estão questionadas e ainda sem resposta.`;
}

function avisoDasDevolucoes(quantas: number, doRamo: ReturnType<typeof useTextoDoRamo>): string {
  if (!quantas) return "";
  return quantas === 1
    ? doRamo(" 1 destas comissões é de atendimento com dinheiro devolvido ao cliente.")
    : doRamo(` ${quantas} destas comissões são de atendimentos com dinheiro devolvido ao cliente.`);
}

function ListaDoProfissional({
  loja,
  profissional,
  filtro,
  onDevolvido,
  onPagar,
  onMudou,
}: {
  loja: string;
  profissional: string;
  filtro: FiltroDeComissoes;
  onDevolvido: (comissao: Comissao) => void;
  onPagar: (comissao: Comissao, tirar: () => void) => void;
  onMudou: () => void;
}) {
  const lista = usePaginasDeComissoes({ loja, profissional, situacao: filtro });
  return (
    <>
      {lista.itens.map((c) => (
        <div
          key={c.id}
          className="flex items-center justify-between gap-3 text-sm py-1 border-b border-border last:border-0"
        >
          <div>
            <span className="text-muted-foreground">
              {/* só o dia: a hora vem junto, no relógio da loja */}
              {(filtro === "paid" ? c.paga_em : c.criada_em)?.slice(0, 10) ?? "—"}
            </span>
            <OrigemDaComissao comissao={c} />
            <HistoricoDaComissao comissao={c} />
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-x-3">
            <span className="font-medium">{formatCents(c.centavos)}</span>
            <ResponderComissao comissao={c} onMudou={onMudou} />
            {c.devolvida ? null : (
              <Button size="sm" variant="ghost" onClick={() => onDevolvido(c)}>
                Serviço devolvido
              </Button>
            )}
            {filtro === "pending" ? (
              <Button size="sm" variant="ghost" onClick={() => onPagar(c, () => lista.tirar(c.id))}>
                Pagar
              </Button>
            ) : null}
          </div>
        </div>
      ))}
      <FimDaLista lista={lista} />
    </>
  );
}
