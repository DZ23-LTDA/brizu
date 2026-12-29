import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, CheckCheck, Percent } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useActiveShop } from "@/hooks/use-active-shop";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { ChaveDoPacote } from "@/components/comissoes/chave-do-pacote";
import { FimDaLista } from "@/components/comissoes/fim-da-lista";
import { OrigemDaComissao } from "@/components/comissoes/origem-da-comissao";
import { GorjetasAEntregar } from "@/components/gorjetas/gorjetas-a-entregar";
import { HistoricoDaComissao, ResponderComissao } from "@/components/comissoes/questionamento";
import { SemComissaoDoEstabelecimento } from "@/components/comissoes/sem-comissao";
import { ServicosSemQuemFez } from "@/components/comissoes/servicos-sem-quem-fez";
import { usePaginasDeComissoes } from "@/components/comissoes/use-paginas-de-comissoes";
import { PagarComAdiantamento } from "@/components/adiantamentos/pagar-com-adiantamento";
import { AdiantamentosDaEquipe } from "@/components/adiantamentos/adiantamentos-da-equipe";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { ErroComMensagemPronta } from "@/lib/comum/erro-com-mensagem-pronta";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatCents } from "@/lib/comum/format";
import { relogioDaLoja } from "@/lib/shop-clock";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import {
  ComissoesMudaram,
  lerResumoDasComissoes,
  pagarTodasAsComissoes,
  type FiltroDeComissoes,
  type Comissao,
  type ResumoDasComissoes,
  type ResumoDoProfissional,
} from "@/lib/financeiro/comissoes";
import {
  lerAdiantamentosDaEquipe,
  pagarComissoesComAdiantamento,
  pagarSemAdiantamento,
  AdiantamentoNovo,
  type PagamentoComAdiantamento,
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
};

function ComissoesPage() {
  const { shop, loading: lendoLoja } = useActiveShop({ kind: "admin" });
  const loja = shop?.id ?? null;
  // o resumo fica junto da loja que o carregou: na troca A→B nada da A é exibido nem
  // clicável, nem no intervalo antes da carga da B (derivado no render)
  const [carga, setCarga] = useState<Carga | null>(null);
  // muda quando a lista de pendentes aberta deixa de valer (pagou tudo, ou uma foi recusada)
  const [recomeco, setRecomeco] = useState(0);
  const [pagando, setPagando] = useState<string | null>(null);
  const [confirmar, setConfirmar] = useState<{ loja: string; profissional: string } | null>(null);
  // quem tem adiantamento em aberto paga por outra janela, que propõe o desconto
  const [comAdiantamento, setComAdiantamento] = useState<{
    loja: string;
    pagamento: PagamentoComAdiantamento;
  } | null>(null);
  const atual = carga?.loja === loja ? carga : null;
  const resumo = atual?.resumo ?? null;

  // só a leitura mais recente grava, e só na loja em vigor AGORA: uma releitura pedida ao fim
  // de um pagamento que terminou depois da troca não traz a loja anterior de volta
  const geracao = useRef(0);
  const lojaAgora = useRef(loja);
  lojaAgora.current = loja;
  const reler = useCallback(async (): Promise<ResumoDasComissoes | null> => {
    if (!loja || loja !== lojaAgora.current) return null;
    const versao = ++geracao.current;
    const [lido, adiantamentos] = await Promise.all([
      lerResumoDasComissoes(loja).catch((e) => {
        logger.error("Comissões: falha ao ler o resumo", resumoDoErro(e));
        return null;
      }),
      lerAdiantamentosDaEquipe(loja).catch((e) => {
        logger.error("Comissões: falha ao ler os adiantamentos", resumoDoErro(e));
        return null;
      }),
    ]);
    if (versao !== geracao.current || loja !== lojaAgora.current) return null;
    setCarga({ loja, versao, resumo: lido, adiantamentos });
    return lido;
  }, [loja]);

  useEffect(() => {
    // confirmação aberta era da loja anterior: voltar a ela não pode reabrir o diálogo sozinho
    setConfirmar(null);
    setComAdiantamento(null);
    void reler();
  }, [reler]);

  // trocar de loja fecha a confirmação: ela era do profissional da loja anterior
  const aPagar =
    confirmar && confirmar.loja === loja
      ? (resumo?.profissionais.find((p) => p.id === confirmar.profissional) ?? null)
      : null;

  /** Paga a conta mostrada na confirmação, inteira. O diálogo fica aberto com o aviso se falhar. */
  async function pagarTudo() {
    if (!loja || !resumo || !aPagar) return;
    setPagando(aPagar.id);
    try {
      if (atual?.adiantamentos) {
        await pagarSemAdiantamento(loja, {
          profissional: aPagar.id,
          nome: aPagar.nome,
          quantidade: aPagar.pendentes,
          total: aPagar.pendente_centavos,
          ate: resumo.ate,
        });
      } else {
        await pagarTodasAsComissoes(loja, resumo.ate, aPagar);
      }
      toast.success("Pagamento registrado. A lista foi atualizada.");
    } catch (e) {
      // o pedido pode ter sido gravado sem a resposta chegar: quem diz o que houve é a releitura
      const novo = await reler();
      setRecomeco((n) => n + 1);
      if (novo && !novo.profissionais.find((p) => p.id === aPagar.id)?.pendentes) {
        toast.info("Estas comissões já estão pagas. A lista foi atualizada.");
        return;
      }
      if (e instanceof AdiantamentoNovo) {
        // esta janela não desconta: fecha, e a próxima propõe o desconto
        toast.error(e.message);
        return;
      }
      if (e instanceof ComissoesMudaram) {
        throw new ErroComMensagemPronta(
          "A conta mudou e nada foi pago. Confira o novo total e confirme de novo.",
        );
      }
      throw new ErroComMensagemPronta(
        mensagemDeErroParaTela(e, "Não foi possível pagar as comissões. Tente de novo."),
      );
    } finally {
      setPagando(null);
    }
    setRecomeco((n) => n + 1);
    await reler();
  }

  const saldoDe = (profissional: string) =>
    atual?.adiantamentos?.find((v) => v.profissional_id === profissional)?.saldo_cents ?? 0;

  /** Paga com o desconto escolhido. A janela fecha sempre: se algo mudou, a conta dela já não vale. */
  async function pagarDescontando(p: PagamentoComAdiantamento, desconto: number) {
    if (!loja) return;
    const recusa = await pagarComissoesComAdiantamento(loja, p, desconto);
    // terminou depois da troca de loja: a janela aberta agora é de outra
    if (loja === lojaAgora.current) setComAdiantamento(null);
    if (recusa) toast.error(recusa);
    else toast.success("Pagamento registrado. A lista foi atualizada.");
    setRecomeco((n) => n + 1);
    await reler();
  }

  /**
   * Paga uma comissão, de quem não tem adiantamento em aberto, e diz se deu certo. A rotina confere a dona, a loja e se surgiu
   * um adiantamento desde a leitura. Sem ter lido os adiantamentos, a tela já avisou que não desconta.
   */
  async function pagarUma(c: Comissao, profissional: { id: string; nome: string }) {
    if (!loja) return false;
    setPagando(c.id);
    let paga = false;
    try {
      if (atual?.adiantamentos) {
        await pagarSemAdiantamento(loja, {
          profissional: profissional.id,
          nome: profissional.nome,
          quantidade: 1,
          total: c.centavos,
          comissoes: [c.id],
        });
      } else {
        const { error } = await supabase.rpc("dz23_pay_commissions", { _commission_ids: [c.id] });
        if (error) throw error;
      }
      paga = true;
      toast.success("Pagamento registrado. A lista foi atualizada.");
    } catch (e) {
      toast.error(
        e instanceof AdiantamentoNovo
          ? e.message
          : e instanceof ComissoesMudaram
            ? "Esta comissão mudou e nada foi pago agora. A lista foi atualizada."
            : e instanceof TypeError
              ? "Não foi possível falar com o servidor. Confira a lista e tente de novo."
              : mensagemDeErroParaTela(e, "Não foi possível pagar as comissões. Tente de novo."),
      );
    } finally {
      setPagando(null);
    }
    if (!paga) setRecomeco((n) => n + 1);
    await reler();
    return paga;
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
                    onClick={() => {
                      const saldo = saldoDe(p.id);
                      if (saldo <= 0) {
                        setConfirmar({ loja: atual!.loja, profissional: p.id });
                        return;
                      }
                      setComAdiantamento({
                        loja: atual!.loja,
                        pagamento: {
                          profissional: p.id,
                          nome: p.nome,
                          quantidade: p.pendentes,
                          total: p.pendente_centavos,
                          saldo,
                          ate: resumo.ate,
                          avisos: avisosDasPendentes(p),
                        },
                      });
                    }}
                    disabled={p.pendentes === 0 || pagando === p.id}
                  >
                    {pagando === p.id ? (
                      <Loader2 className="h-4 w-4 animate-spin mr-1" />
                    ) : (
                      <CheckCheck className="h-4 w-4 mr-1" />
                    )}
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
                        pagando={pagando}
                        onPagar={async (c) => {
                          const saldo = saldoDe(p.id);
                          if (saldo <= 0) return pagarUma(c, p);
                          setComAdiantamento({
                            loja: atual!.loja,
                            pagamento: {
                              profissional: p.id,
                              nome: p.nome,
                              quantidade: 1,
                              total: c.centavos,
                              saldo,
                              comissoes: [c.id],
                            },
                          });
                          return false;
                        }}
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
      {comAdiantamento && comAdiantamento.loja === loja ? (
        <PagarComAdiantamento
          pagamento={comAdiantamento.pagamento}
          onFechar={() => setComAdiantamento(null)}
          onPagar={(desconto) => pagarDescontando(comAdiantamento.pagamento, desconto)}
        />
      ) : null}
      {shop ? <GorjetasAEntregar key={shop.id} loja={shop.id} fuso={relogioDaLoja(shop)} /> : null}
      <ConfirmarAcao
        aberto={aPagar !== null}
        onFechar={() => setConfirmar(null)}
        titulo="Pagar as comissões pendentes?"
        descricao={
          aPagar &&
          `${aPagar.pendentes === 1 ? "Vai passar a constar como paga 1 comissão" : `Vão passar a constar como pagas ${aPagar.pendentes} comissões`} de ${aPagar.nome}, no total de ${formatCents(aPagar.pendente_centavos)}.${avisosDasPendentes(aPagar)}`
        }
        rotuloConfirmar="Registrar pagamento"
        destrutiva={false}
        onConfirmar={pagarTudo}
      />
    </div>
  );
}

/** O que a dona precisa saber antes de pagar tudo, em qualquer das janelas. */
const avisosDasPendentes = (p: ResumoDoProfissional): string =>
  avisoDasQuestionadas(p.pendentes_questionadas) + avisoDasDevolucoes(p.pendentes_com_devolucao);

function avisoDasQuestionadas(quantas: number): string {
  if (quantas === 0) return "";
  return quantas === 1
    ? " 1 destas comissões está questionada e ainda sem resposta."
    : ` ${quantas} destas comissões estão questionadas e ainda sem resposta.`;
}

function avisoDasDevolucoes(quantas: number): string {
  if (!quantas) return "";
  return quantas === 1
    ? " 1 destas comissões é de atendimento com dinheiro devolvido ao cliente."
    : ` ${quantas} destas comissões são de atendimentos com dinheiro devolvido ao cliente.`;
}

function ListaDoProfissional({
  loja,
  profissional,
  filtro,
  pagando,
  onPagar,
  onMudou,
}: {
  loja: string;
  profissional: string;
  filtro: FiltroDeComissoes;
  pagando: string | null;
  onPagar: (comissao: Comissao) => Promise<boolean>;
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
          <div className="flex items-center gap-3">
            <span className="font-medium">{formatCents(c.centavos)}</span>
            <ResponderComissao comissao={c} onMudou={onMudou} />
            {filtro === "pending" ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={async () => {
                  if (await onPagar(c)) lista.tirar(c.id);
                }}
                disabled={pagando === c.id}
              >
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
