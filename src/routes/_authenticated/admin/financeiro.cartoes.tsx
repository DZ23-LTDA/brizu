import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CreditCard, Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useActiveShop } from "@/hooks/use-active-shop";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { rotuloMetodoPagamento } from "@/lib/financeiro/metodo-pagamento";
import {
  dataValida,
  hojeNaLoja,
  inicioDoMes,
  inicioDoMesSeguinte,
  instanteNaLoja,
  somarDias,
  relogioDaLoja,
} from "@/lib/shop-clock";

export const Route = createFileRoute("/_authenticated/admin/financeiro/cartoes")({
  head: () => ({ meta: [{ title: "Total por forma de pagamento — Brizu" }] }),
  component: PaymentsPage,
});

function brl(cents: number) {
  return `R$ ${(cents / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** "3 comandas, 1 pacote e 2 mensalidades do clube"; sem pacote nem clube, só as comandas. */
function oQueSomou(comandas: number, pacotes: number, clube: number): string {
  const partes = [`${comandas} ${comandas === 1 ? "comanda" : "comandas"}`];
  if (pacotes) partes.push(`${pacotes} ${pacotes === 1 ? "pacote" : "pacotes"}`);
  if (clube) partes.push(`${clube} ${clube === 1 ? "mensalidade" : "mensalidades"} do clube`);
  return new Intl.ListFormat("pt-BR").format(partes);
}

function PaymentsPage() {
  const { shop, loading: shopLoading } = useActiveShop({ kind: "admin" });

  // mês corrente NO RELÓGIO DA LOJA (antes: toISOString do navegador, que depois
  // das 21h em Brasília já é o dia seguinte em UTC)
  // um "hoje" só para as duas datas: na virada do mês o período não abrange dois meses
  const [abertura] = useState(() => new Date());
  const hojeNaAbertura = hojeNaLoja(abertura, relogioDaLoja(shop));
  // nulo: a dona não mexeu, e vale o mês da loja (que chega depois da tela)
  const [fromEscolhido, setFrom] = useState<string | null>(null);
  const [toEscolhido, setTo] = useState<string | null>(null);
  const from = fromEscolhido ?? inicioDoMes(hojeNaAbertura);
  const to = toEscolhido ?? somarDias(inicioDoMesSeguinte(hojeNaAbertura), -1);
  const datasPreenchidas = dataValida(from) && dataValida(to);
  // até 1 ano (de 00:00 do De a 00:00 do dia seguinte ao Até: no máximo 366
  // dias); o banco recusa mais que isso (brizu_financeiro_pagamentos, 22023)
  const periodoLongo = datasPreenchidas && to > somarDias(from, 365);
  const periodoValido = datasPreenchidas && from <= to && !periodoLongo;

  const { data, isLoading, isError, error, isFetching, refetch } = useQuery({
    enabled: !!shop?.id && periodoValido,
    queryKey: ["payments-by-method", shop?.id, shop?.timezone, from, to],
    // erro não se repete sozinho: a tela mostra o aviso com Tentar de novo
    // (e "só a dona" não melhora tentando de novo)
    retry: false,
    queryFn: async ({ signal }) => {
      if (!shop?.id) return null;
      // Período em instantes da loja: de 00:00 do "De" até antes de 00:00 do dia
      // seguinte ao "Até" (antes, "T00:00:00" sem fuso era lido em UTC e
      // deslocava ~3 h; PLANO-BRIZU 2.3d).
      const inicio = instanteNaLoja(from, "00:00", shop.timezone).toISOString();
      const fim = instanteNaLoja(somarDias(to, 1), "00:00", shop.timezone).toISOString();
      // Somado NO BANCO pela RPC brizu_financeiro_pagamentos (migrações
      // 20261124002160 e 20261124002180): ela confere que quem pede é a DONA da loja e soma numa
      // instrução só, por método, o valor recebido (total_cents, que já é o
      // líquido do desconto). Antes o navegador lia as comandas em páginas e somava aqui;
      // a RLS de comandas deixa qualquer membro da loja ler, então nada no
      // banco limitava o financeiro à dona (PLANO-BRIZU 2.3k).
      const { data: bruto, error: erroSoma } = await supabase
        .rpc("brizu_financeiro_pagamentos", { _shop_id: shop.id, _inicio: inicio, _fim: fim })
        .abortSignal(signal);
      // erro vira estado de erro na tela, nunca "R$ 0,00 / nenhuma comanda"
      if (erroSoma) throw erroSoma;
      // resposta { linhas, comandas, pacotes, clube, devolvido_cents, fechada_sem_data } (20261124003520). Fora desse formato,
      // ou com número ilegível, é erro: nunca R$ 0,00 nem NaN na tela
      const resposta = bruto as {
        linhas?: unknown;
        comandas?: unknown;
        pacotes?: unknown;
        clube?: unknown;
        devolvido_cents?: unknown;
        fechada_sem_data?: unknown;
      } | null;
      if (!resposta || typeof resposta !== "object" || !Array.isArray(resposta.linhas)) {
        throw new Error("pagamentos: resposta fora do formato");
      }
      // comanda FECHADA sem data de fechamento na loja: o total ficaria menor que o
      // real, então a tela diz "Indisponível" em vez de somar (PLANO-BRIZU R25)
      if (resposta.fechada_sem_data) return { indisponivel: true as const };
      const linhas = resposta.linhas as Array<{
        metodo: string | null;
        quantidade: unknown;
        liquido_cents: unknown;
      }>;
      // códigos diferentes podem ter o mesmo rótulo na tela: soma por rótulo
      const byMethod = new Map<string, { count: number; total: number }>();
      let grandTotal = 0;
      // a comanda paga em duas partes (online e no local) aparece em duas linhas: contam as comandas
      const quantidade = Number(resposta.comandas ?? Number.NaN);
      // ausentes = banco sem a 20261124003520, que só soma comandas
      const pacotes = Number(resposta.pacotes ?? 0);
      const clube = Number(resposta.clube ?? 0);
      const devolvido = Number(resposta.devolvido_cents ?? 0);
      if (![quantidade, pacotes, clube, devolvido].every(Number.isFinite)) {
        throw new Error("pagamentos: número fora do formato");
      }
      for (const l of linhas) {
        const m = rotuloMetodoPagamento(l.metodo);
        const qtd = Number(l.quantidade);
        const valor = Number(l.liquido_cents);
        if (!Number.isFinite(qtd) || !Number.isFinite(valor)) {
          throw new Error("pagamentos: número fora do formato");
        }
        const cur = byMethod.get(m) ?? { count: 0, total: 0 };
        cur.count += qtd;
        cur.total += valor;
        byMethod.set(m, cur);
        grandTotal += valor;
      }
      return {
        indisponivel: false as const,
        quantidade,
        pacotes,
        clube,
        devolvido,
        byMethod: [...byMethod.entries()].sort((a, b) => b[1].total - a[1].total),
        grandTotal,
      };
    },
  });
  // quem não é a dona recebe 42501 com a mensagem da RPC: dizer isso, sem botão
  // de repetir. Outro 42501 (ex.: EXECUTE não concedido) é falha técnica.
  const erroBanco = error as { code?: string; message?: string } | null;
  const semAcesso =
    erroBanco?.code === "42501" && (erroBanco.message ?? "").includes("restrito ao dono");

  if (!shop)
    return shopLoading ? (
      <div className="flex items-center gap-2 p-8 text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Carregando…
      </div>
    ) : (
      <div className="p-6 text-sm text-muted-foreground">Cadastre uma empresa primeiro.</div>
    );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-semibold flex items-center gap-2">
            <CreditCard className="h-6 w-6" /> Total por forma de pagamento
          </h1>
          <p className="text-sm text-muted-foreground">
            Comandas fechadas, pacotes vendidos e mensalidades do clube
          </p>
        </div>
        <div className="flex flex-wrap gap-2 items-end">
          <div>
            <Label htmlFor="pagamentos-de" className="text-xs">
              De
            </Label>
            <Input
              id="pagamentos-de"
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="pagamentos-ate" className="text-xs">
              Até
            </Label>
            <Input
              id="pagamentos-ate"
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </div>
        </div>
      </div>

      {!periodoValido ? (
        <p role="status" className="text-sm text-muted-foreground">
          {!datasPreenchidas
            ? "Preencha as datas “De” e “Até” para ver os pagamentos."
            : periodoLongo
              ? "Escolha um período de até 1 ano."
              : "Escolha um período válido: a data “De” não pode ser depois da data “Até”."}
        </p>
      ) : isError && semAcesso ? (
        <div
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm"
        >
          Só a dona do estabelecimento vê os pagamentos.
        </div>
      ) : isError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm"
        >
          <span>Não foi possível carregar os pagamentos do período.</span>
          <Button size="sm" variant="outline" onClick={() => void refetch()} disabled={isFetching}>
            Tentar de novo
          </Button>
        </div>
      ) : isLoading || !data ? (
        <div className="flex items-center gap-2 p-8 text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Carregando…
        </div>
      ) : data.indisponivel ? (
        <div
          role="status"
          className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-4 text-sm"
        >
          <p className="font-medium">Total indisponível</p>
          <p className="mt-1 text-muted-foreground">
            Há comanda fechada sem a data de fechamento neste estabelecimento, e o total ficaria
            menor que o real. Fale com o suporte para corrigir a data dessa comanda.
          </p>
        </div>
      ) : (
        <>
          <Card className="p-4">
            <div className="text-xs text-muted-foreground">Total recebido</div>
            <div className="text-3xl font-semibold mt-1">{brl(data.grandTotal)}</div>
            <div className="text-xs text-muted-foreground mt-1">
              {oQueSomou(data.quantidade, data.pacotes, data.clube)}
            </div>
            {data.devolvido > 0 && (
              <p className="mt-2 text-sm">{`Devolvido no período: ${brl(data.devolvido)}`}</p>
            )}
            <p className="mt-2 text-xs text-muted-foreground">
              Ficam de fora: atendimento concluído sem comanda, sinal de horário ainda não atendido,
              valor que ficou de um cancelamento, gorjeta e lançamento feito à mão. O devolvido não
              é descontado do total. O resultado do mês está em Entradas e saídas.
            </p>
          </Card>

          <Card className="p-4">
            <h3 className="font-medium mb-3">Por método de pagamento</h3>
            {data.byMethod.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nenhum recebimento no período.</p>
            ) : (
              <div className="space-y-2">
                {data.byMethod.map(([method, info]) => {
                  const pct = data.grandTotal > 0 ? (info.total / data.grandTotal) * 100 : 0;
                  return (
                    <div key={method} className="border-b pb-2 last:border-0">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <Badge variant="outline">{method}</Badge>
                          <span className="text-xs text-muted-foreground">
                            {info.count} {info.count === 1 ? "recebimento" : "recebimentos"}
                          </span>
                        </div>
                        <div className="font-semibold">{brl(info.total)}</div>
                      </div>
                      <div className="h-2 bg-muted rounded mt-2 overflow-hidden">
                        <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
                      </div>
                      <div className="text-xs text-muted-foreground mt-1">
                        {pct.toFixed(1)}% do total
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
