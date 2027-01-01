import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { AlertTriangle, Loader2, Package } from "lucide-react";
import { MeusClubes } from "@/components/clube/meus-clubes";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { listMyPackages } from "@/lib/financeiro/packages.functions";
import {
  jaVenceu,
  percentualUsado,
  sessoesRestantes,
  situacaoDoPacote,
  type MeuPacote,
} from "@/lib/cliente/meus-pacotes";
import { formatCents, formatDateBR } from "@/lib/comum/format";
import { rotulo, PACOTE_VENDIDO } from "@/lib/comum/rotulos";

export const Route = createFileRoute("/_authenticated/app/pacotes")({
  component: MyPackagesPage,
});

function MyPackagesPage() {
  const list = useServerFn(listMyPackages);
  const [rows, setRows] = useState<MeuPacote[]>([]);
  const [loading, setLoading] = useState(true);
  const [erro, setErro] = useState(false);
  // só a resposta da chamada mais recente vale (dois cliques em "Tentar de
  // novo" ou resposta que chega depois de sair da tela não sobrescrevem nada)
  const ultima = useRef(0);

  const carregar = useCallback(() => {
    const minha = ++ultima.current;
    const vale = () => ultima.current === minha;
    setLoading(true);
    setErro(false);
    list()
      .then((r) => {
        if (vale()) setRows(r);
      })
      .catch(() => {
        // o motivo técnico fica no log do servidor; aqui só a frase
        if (vale()) setErro(true);
      })
      .finally(() => {
        if (vale()) setLoading(false);
      });
  }, [list]);

  useEffect(() => {
    carregar();
    return () => {
      ultima.current += 1;
    };
  }, [carregar]);

  return (
    <div className="container mx-auto px-4 py-6 space-y-6">
      <MeusClubes />
      <div>
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <Package className="h-6 w-6 text-primary" aria-hidden="true" /> Meus Pacotes
        </h1>
        <p className="text-muted-foreground text-sm">
          Sessões disponíveis nos estabelecimentos onde você comprou pacotes.
        </p>
      </div>

      {loading ? (
        <div className="flex justify-center py-12" role="status" aria-label="Carregando pacotes">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" aria-hidden="true" />
        </div>
      ) : erro ? (
        <Card className="p-8 text-center space-y-3" role="alert">
          <AlertTriangle className="h-6 w-6 mx-auto text-destructive" aria-hidden="true" />
          <p className="text-sm text-muted-foreground">
            Não foi possível carregar seus pacotes agora.
          </p>
          <Button variant="outline" size="sm" className="min-h-11" onClick={() => carregar()}>
            Tentar de novo
          </Button>
        </Card>
      ) : rows.length === 0 ? (
        <Card className="p-8 text-center text-muted-foreground" role="status">
          Você ainda não tem pacotes.
        </Card>
      ) : (
        <div className="grid gap-3">
          {rows.map((r) => {
            const situacao = situacaoDoPacote(r);
            return (
              <Card key={r.id} className="p-4 space-y-3">
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div>
                    <div className="font-semibold">{r.pacote}</div>
                    <div className="text-sm text-muted-foreground">{r.loja}</div>
                    {r.servicos.length > 0 && (
                      <div className="text-sm text-muted-foreground">{r.servicos.join(", ")}</div>
                    )}
                  </div>
                  <Badge variant={situacao === "active" ? "default" : "secondary"}>
                    {rotulo(PACOTE_VENDIDO, situacao)}
                  </Badge>
                </div>
                <div className="space-y-1">
                  <div className="flex justify-between text-sm">
                    <span>
                      {r.status === "canceled"
                        ? "Nenhuma sessão disponível"
                        : `${sessoesRestantes(r)} sessões restantes`}
                    </span>
                    <span className="text-muted-foreground">
                      {r.sessoes_usadas}/{r.total_sessoes}
                    </span>
                  </div>
                  <Progress
                    value={percentualUsado(r)}
                    aria-label={`Sessões usadas do pacote ${r.pacote}`}
                  />
                </div>
                {r.devolvido_cents > 0 && (
                  <p className="text-sm">
                    {r.status === "canceled" ? "Cancelado, com devolução" : "Devolução"} de{" "}
                    {formatCents(r.devolvido_cents)}.
                  </p>
                )}
                {r.cancelado_em && (
                  <p className="text-sm text-muted-foreground">
                    Cancelado em {formatDateBR(r.cancelado_em, r.loja_fuso)}
                  </p>
                )}
                {r.status === "canceled" && (
                  <p className="text-sm">
                    Este pacote não está mais ativo. Dúvidas? Fale com{" "}
                    <Link
                      to="/$slug"
                      params={{ slug: r.loja_slug }}
                      className="font-medium underline underline-offset-4"
                    >
                      {r.loja}
                    </Link>
                    .
                  </p>
                )}
                {r.vence_em && r.status !== "canceled" && (
                  <div className="text-xs text-muted-foreground">
                    {jaVenceu(r) ? "Venceu em" : "Vence em"} {formatDateBR(r.vence_em, r.loja_fuso)}
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
