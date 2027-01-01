import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Loader2 } from "lucide-react";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { MenosReais } from "@/components/financeiro/menos-reais";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useAuth } from "@/hooks/use-auth";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import { separarDevolucoes } from "@/lib/financeiro/devolucoes";
import { DIAS_NO_MAXIMO, lerUnidades, type NumerosDaUnidade } from "@/lib/financeiro/unidades";

function reais(centavos: number) {
  return `R$ ${(Math.abs(centavos) / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function Numeros({ n }: { n: NumerosDaUnidade }) {
  const { devolucoes, despesas, resultado } = separarDevolucoes(n.livro);
  return (
    <>
      <TableCell className="text-right tabular-nums">{n.atendimentos.concluidos}</TableCell>
      <TableCell className="text-right tabular-nums">{reais(n.livro.receitas_centavos)}</TableCell>
      <TableCell className="text-right tabular-nums">{reais(devolucoes)}</TableCell>
      <TableCell className="text-right tabular-nums">{reais(despesas)}</TableCell>
      <TableCell className="text-right tabular-nums">
        {resultado < 0 ? <MenosReais>{reais(resultado)}</MenosReais> : reais(resultado)}
      </TableCell>
    </>
  );
}

/**
 * As unidades de quem é dona, somadas (PLANO-BRIZU 1.231). `de` e `ate` são o período da tela de
 * Relatórios; cada unidade conta os dias no próprio fuso.
 */
export function MinhasUnidades({ de, ate }: { de: string; ate: string }) {
  const periodoLongo = (Date.parse(ate) - Date.parse(de)) / 86_400_000 >= DIAS_NO_MAXIMO;
  // as lojas saem de quem está logado: o cache de uma conta nunca aparece para outra
  const { user } = useAuth();
  const doRamo = useTextoDoRamo();
  const { data, isError, isFetching, refetch } = useQuery({
    enabled: !periodoLongo,
    queryKey: ["unidades", user?.id, de, ate],
    queryFn: () => lerUnidades(de, ate),
  });

  const faltando = data?.lojas.filter((l) => l.erro).map((l) => l.nome) ?? [];

  return (
    <div className="space-y-4">
      {periodoLongo ? (
        <p className="p-8 text-sm text-muted-foreground" role="status">
          Escolha um período de até {DIAS_NO_MAXIMO} dias para somar as unidades.
        </p>
      ) : isError && !data ? (
        <AvisoDeErro
          mensagem="Não foi possível somar as unidades."
          onTentar={() => void refetch()}
          tentando={isFetching}
        />
      ) : !data ? (
        <div className="flex items-center gap-2 p-8 text-muted-foreground" role="status">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Somando as unidades…
        </div>
      ) : (
        <>
          {isError && (
            <AvisoDeErro
              mensagem="Não foi possível atualizar. Os números abaixo podem estar desatualizados."
              onTentar={() => void refetch()}
              tentando={isFetching}
            />
          )}
          {data.faltaram > 0 && (
            <AvisoDeErro
              mensagem={`Não entrou na soma: ${faltando.join(", ")}. O total abaixo não ${faltando.length === 1 ? "a" : "as"} inclui.`}
              onTentar={() => void refetch()}
              tentando={isFetching}
            />
          )}
          <Card className="overflow-x-auto p-2">
            <Table rotuloDaRolagem="Unidades somadas">
              <caption className="sr-only">Números de cada unidade e o total no período</caption>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">Unidade</TableHead>
                  <TableHead scope="col" className="text-right">
                    Concluídos
                  </TableHead>
                  <TableHead scope="col" className="text-right">
                    Receitas
                  </TableHead>
                  <TableHead scope="col" className="text-right">
                    Devoluções
                  </TableHead>
                  <TableHead scope="col" className="text-right">
                    Despesas
                  </TableHead>
                  <TableHead scope="col" className="text-right">
                    Resultado
                  </TableHead>
                  <TableHead scope="col" className="text-right">
                    {doRamo("Clientes")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.lojas.map((loja) => (
                  <TableRow key={loja.id}>
                    <th scope="row" className="p-2 text-left font-medium">
                      {loja.nome}
                      {!loja.erro && loja.vencida && (
                        <Badge variant="outline" className="ml-2">
                          plano vencido
                        </Badge>
                      )}
                    </th>
                    {loja.erro ? (
                      <TableCell colSpan={6} className="text-destructive">
                        não carregou
                      </TableCell>
                    ) : (
                      <>
                        <Numeros n={loja} />
                        <TableCell className="text-right tabular-nums">
                          {loja.clientes.total} ({loja.clientes.novos} novos)
                        </TableCell>
                      </>
                    )}
                  </TableRow>
                ))}
              </TableBody>
              <TableFooter>
                <TableRow>
                  <th scope="row" className="p-2 text-left font-semibold">
                    {data.faltaram === 0
                      ? "Total"
                      : `Total sem ${data.faltaram} ${data.faltaram === 1 ? "unidade" : "unidades"}`}
                  </th>
                  <Numeros n={data.total} />
                  {/* a mesma pessoa pode ser cliente de duas: somar fichas contaria duas vezes */}
                  <TableCell className="text-right">
                    <span aria-hidden="true">—</span>
                    <span className="sr-only">não se soma entre unidades</span>
                  </TableCell>
                </TableRow>
              </TableFooter>
            </Table>
          </Card>
        </>
      )}
      <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
        <p className="text-sm text-muted-foreground">
          Cada unidade paga o próprio plano. O teste grátis é um por pessoa.
        </p>
        <Button asChild variant="outline">
          <Link to="/comecar" search={{ nova: 1 }}>
            Cadastrar outra unidade
          </Link>
        </Button>
      </Card>
    </div>
  );
}
