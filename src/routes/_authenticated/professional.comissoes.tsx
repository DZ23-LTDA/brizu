import { createFileRoute } from "@tanstack/react-router";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Fragment, useEffect, useState } from "react";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { useActiveShop } from "@/hooks/use-active-shop";
import { ContextSwitcher } from "@/components/context-switcher";
import { FimDaLista } from "@/components/comissoes/fim-da-lista";
import { OrigemDaComissao } from "@/components/comissoes/origem-da-comissao";
import { HistoricoDaComissao, QuestionarComissao } from "@/components/comissoes/questionamento";
import { MeusAtendimentosSemComissao } from "@/components/comissoes/sem-comissao";
import { MinhasGorjetas } from "@/components/gorjetas/minhas-gorjetas";
import { MeusAdiantamentos } from "@/components/adiantamentos/meus-adiantamentos";
import { usePaginasDeComissoes } from "@/components/comissoes/use-paginas-de-comissoes";
import { formatCents } from "@/lib/comum/format";
import { relogioDaLoja } from "@/lib/shop-clock";
import { lerMinhasComissoes, type MinhasComissoes } from "@/lib/financeiro/comissoes";
import { RamosDaTelaProvider } from "@/hooks/use-texto-do-ramo";

export const Route = createFileRoute("/_authenticated/professional/comissoes")({
  component: ProComissoes,
});

const SITUACAO = { pending: "Pendente", paid: "Pago", canceled: "Cancelada" } as const;

function ProComissoes() {
  // loja do contexto de profissional ativo, ou a única possível (nunca a "primeira")
  const {
    shop,
    shopId: lojaResolvida,
    precisaEscolher,
    loading: lojaCarregando,
  } = useActiveShop({ kind: "professional" });
  // terminou sem loja resolvida e sem escolha pendente: não há loja de profissional (não fica
  // "carregando"). Usa a loja RESOLVIDA, não a carregada: logo após uma troca válida o
  // objeto da loja nova ainda não chegou, e isso não é "sem loja".
  const semLoja = !lojaCarregando && !lojaResolvida && !precisaEscolher;
  // loja de onde vieram os dados na tela: na troca A→B os da A não aparecem
  const [lojaDosDados, setLojaDosDados] = useState<string | null>(null);
  const carregado = !!shop?.id && lojaDosDados === shop.id;
  const [somas, setSomas] = useState<MinhasComissoes | null>(null);
  const [loading, setLoading] = useState(true);
  // loja cuja última carga falhou: totais "—" e o erro com "Tentar de novo", nunca R$ 0,00
  // inventado nem "Carregando…" para sempre
  const [lojaComFalha, setLojaComFalha] = useState<string | null>(null);
  const falhou = !!shop?.id && lojaComFalha === shop.id;
  const [tentativa, setTentativa] = useState(0);
  // questionou ou retirou: só a lista recomeça, porque os totais não mudam
  const [mudancas, setMudancas] = useState(0);
  // troca de loja: a carga nova começa já neste render (nenhum quadro com dado da carga
  // anterior antes de o efeito rodar)
  const [lojaDaTela, setLojaDaTela] = useState<string | null>(shop?.id ?? null);
  if ((shop?.id ?? null) !== lojaDaTela) {
    setLojaDaTela(shop?.id ?? null);
    setLoading(true);
    setLojaComFalha(null);
  }

  useEffect(() => {
    if (!shop?.id) return;
    const loja = shop.id;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setLojaComFalha(null);
      try {
        const lidas = await lerMinhasComissoes(loja);
        if (cancelled) return;
        setSomas(lidas);
        setLojaDosDados(loja);
        setLoading(false);
      } catch (e) {
        if (cancelled) return;
        logger.error("Comissões do profissional: falha ao carregar", resumoDoErro(e));
        setLojaComFalha(loja);
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [shop?.id, tentativa]);

  // totais e histórico só da loja em vigor (na troca, nada da anterior aparece)
  // e só depois que a carga em curso termina: num "Tentar de novo" os totais antigos não
  // reaparecem como se fossem atuais enquanto a consulta nova ainda está em voo
  const minhas = carregado && !falhou && !loading ? somas : null;
  const vazio = falhou ? "—" : "…";

  return (
    <RamosDaTelaProvider value={shop?.ramos}>
      <div className="space-y-6">
        {precisaEscolher && (
          // você atende em mais de uma loja e nenhuma está escolhida: a tela não adivinha
          <Card className="flex flex-wrap items-center gap-3 p-4 text-sm">
            <span role="status">
              Você atende em mais de um estabelecimento. Escolha qual para continuar:
            </span>
            <ContextSwitcher compact />
          </Card>
        )}
        {semLoja && (
          <Card role="status" className="p-4 text-sm">
            Nenhum estabelecimento encontrado para o seu perfil de profissional.
          </Card>
        )}
        <div>
          <h1 className="text-2xl font-bold">Minhas comissões</h1>
          <p className="text-sm text-muted-foreground">Visualize valores pendentes e pagos.</p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {minhas?.hoje_centavos !== undefined && (
            <Card className="p-5 md:col-span-2">
              <div className="text-sm text-muted-foreground">Comissão de hoje</div>
              <div className="mt-2 text-2xl font-bold">{formatCents(minhas.hoje_centavos)}</div>
              {minhas.hoje_centavos === 0 && (
                <p className="mt-1 text-xs text-muted-foreground">
                  Aparece aqui quando você conclui um atendimento com comissão.
                </p>
              )}
            </Card>
          )}
          <Card className="p-5">
            <div className="text-sm text-muted-foreground">Pendente</div>
            <div className="mt-2 text-2xl font-bold text-status-aviso-fg">
              {minhas ? formatCents(minhas.pendente_centavos) : vazio}
            </div>
            <div className="text-xs text-muted-foreground mt-1">
              {minhas ? `${minhas.pendentes} lançamento(s)` : vazio}
            </div>
          </Card>
          <Card className="p-5">
            <div className="text-sm text-muted-foreground">Pago</div>
            <div className="mt-2 text-2xl font-bold text-status-sucesso-fg">
              {minhas ? formatCents(minhas.pago_centavos) : vazio}
            </div>
            <div className="text-xs text-muted-foreground mt-1">
              {minhas ? `${minhas.pagas} lançamento(s)` : vazio}
            </div>
          </Card>
        </div>

        <Card className="p-0 overflow-hidden">
          <div className="px-5 py-3 border-b text-sm font-medium">Histórico</div>
          {precisaEscolher || semLoja ? null : falhou ? (
            <div role="alert" className="flex flex-wrap items-center gap-3 p-6 text-sm">
              <span>Não foi possível carregar as suas comissões. Confira a conexão.</span>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  // o alerta (e o botão) somem já: duplo clique não dispara duas cargas
                  setLojaComFalha(null);
                  setLoading(true);
                  setTentativa((t) => t + 1);
                }}
              >
                Tentar de novo
              </Button>
            </div>
          ) : !minhas || !shop ? (
            <div className="p-6 text-sm text-muted-foreground">Carregando…</div>
          ) : (
            // outra loja ou nova tentativa: a lista recomeça junto com as somas
            <Historico
              key={`${shop.id}|${tentativa}|${mudancas}`}
              loja={shop.id}
              onMudou={() => setMudancas((n) => n + 1)}
            />
          )}
        </Card>
        {shop?.id ? (
          <Fragment key={shop.id}>
            <MeusAtendimentosSemComissao loja={shop.id} />
            <MeusAdiantamentos loja={shop.id} fuso={relogioDaLoja(shop)} />
            <MinhasGorjetas loja={shop.id} fuso={relogioDaLoja(shop)} />
          </Fragment>
        ) : null}
      </div>
    </RamosDaTelaProvider>
  );
}

function Historico({ loja, onMudou }: { loja: string; onMudou: () => void }) {
  const lista = usePaginasDeComissoes({ loja });
  if (lista.fase === "pronto" && lista.itens.length === 0) {
    return (
      <div className="p-6 text-sm text-muted-foreground">Nenhuma comissão registrada ainda.</div>
    );
  }
  return (
    <>
      <ul className="divide-y">
        {lista.itens.map((c) => (
          <li key={c.id} className="px-5 py-3 flex items-center justify-between gap-3">
            <div className="text-sm">
              <div>{c.criada_em}</div>
              {c.atendimento && (
                <div className="text-xs text-muted-foreground">
                  Atendimento {c.atendimento.slice(0, 8)}
                </div>
              )}
              <OrigemDaComissao comissao={c} />
              <HistoricoDaComissao comissao={c} />
            </div>
            <div className="flex items-center gap-3">
              <span className="font-medium">{formatCents(c.centavos)}</span>
              <Badge variant={c.situacao === "paid" ? "default" : "secondary"}>
                {SITUACAO[c.situacao]}
              </Badge>
              <QuestionarComissao comissao={c} onMudou={onMudou} />
            </div>
          </li>
        ))}
      </ul>
      <div className="px-5 py-3 empty:hidden">
        <FimDaLista lista={lista} />
      </div>
    </>
  );
}
