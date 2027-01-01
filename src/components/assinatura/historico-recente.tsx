import { History, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatCents, formatDateBR } from "@/lib/comum/format";
import type {
  CobrancasDoPlano,
  SituacaoDaCobranca,
} from "@/lib/financeiro/billing/cobrancas-do-plano.functions";

const TEXTO: Record<SituacaoDaCobranca, string> = {
  paga: "Pago",
  em_aberto: "Em aberto",
  recusada: "Pagamento recusado",
  cancelada: "Cancelada",
  devolvida: "Devolvida",
  devolvida_em_parte: "Devolvida em parte",
};

export type PixAntigo = {
  id: string;
  plan_code: string;
  amount_cents: number;
  status: string;
  created_at: string;
};

const valorDe = (centavos: number, moeda: string) =>
  moeda === "brl"
    ? formatCents(centavos)
    : new Intl.NumberFormat("pt-BR", { style: "currency", currency: moeda.toUpperCase() }).format(
        centavos / 100,
      );

/** As últimas cobranças do plano: faturas do cartão (de quem contratou) e o Pix antigo, se houver. */
export function HistoricoRecente({
  cartao,
  carregando,
  falhou,
  tentando,
  onTentarDeNovo,
  pix,
  fuso,
  onRegularizar,
  abrindo,
}: {
  cartao: CobrancasDoPlano | undefined;
  carregando: boolean;
  falhou: boolean;
  tentando: boolean;
  onTentarDeNovo: () => void;
  pix: PixAntigo[];
  fuso: string;
  /** abre "Cartão e faturas"; ausente para quem não pode abrir */
  onRegularizar?: () => void;
  abrindo: boolean;
}) {
  const doCartao = cartao?.situacao === "ok" ? cartao.cobrancas : [];
  const linhas = [
    ...doCartao.map((c) => ({
      id: c.id,
      titulo: "Mensalidade",
      quando: c.quando,
      valor: valorDe(c.valorCentavos, c.moeda),
      situacao: TEXTO[c.situacao],
      link: c.link,
      pendente: c.situacao === "em_aberto" || c.situacao === "recusada",
    })),
    ...pix.map((p) => ({
      id: p.id,
      titulo: `PIX ${p.plan_code}`,
      quando: p.created_at,
      valor: formatCents(p.amount_cents),
      situacao: p.status,
      link: null,
      pendente: false,
    })),
  ]
    .sort((a, b) => Date.parse(b.quando) - Date.parse(a.quando))
    .slice(0, 5);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-lg flex items-center gap-2">
          <History className="w-4 h-4" aria-hidden /> Histórico Recente
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="space-y-4">
          {carregando ? (
            <div role="status" aria-label="Carregando cobranças" className="space-y-3">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          ) : (
            <>
              {linhas.map((tx) => (
                <div key={tx.id} className="flex items-center justify-between gap-2 text-sm">
                  <div className="flex flex-col">
                    <span className="font-medium">{tx.titulo}</span>
                    <span className="text-xs text-muted-foreground">
                      {formatDateBR(tx.quando, fuso)}
                    </span>
                    {tx.link && (
                      // pagamento só fora do app nativo (regra das lojas)
                      <a
                        href={tx.link}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="so-web inline-flex min-h-11 items-center text-xs text-primary underline underline-offset-2"
                      >
                        Ver fatura
                      </a>
                    )}
                  </div>
                  <div className="flex flex-col items-end">
                    <span className="font-bold">{tx.valor}</span>
                    <Badge variant="outline" className="text-xs h-5">
                      {tx.situacao}
                    </Badge>
                    {tx.pendente && onRegularizar && (
                      <Button
                        variant="link"
                        className="so-web h-11 px-0 text-xs underline underline-offset-2"
                        disabled={abrindo}
                        onClick={onRegularizar}
                      >
                        Cartão e faturas
                      </Button>
                    )}
                  </div>
                </div>
              ))}
              {falhou ? (
                <div role="alert" className="flex flex-col items-center gap-2 py-2">
                  <p className="text-xs text-muted-foreground text-center">
                    Não foi possível carregar as cobranças agora.
                  </p>
                  <Button
                    variant="outline"
                    className="h-11"
                    disabled={tentando}
                    onClick={onTentarDeNovo}
                  >
                    {tentando && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
                    Tentar de novo
                  </Button>
                </div>
              ) : cartao?.situacao === "so_quem_contratou" ? (
                <p className="text-xs text-muted-foreground text-center py-4">
                  As faturas aparecem só para quem contratou o plano.
                </p>
              ) : linhas.length === 0 ? (
                <p className="text-xs text-muted-foreground text-center py-4">
                  Nenhuma transação encontrada.
                </p>
              ) : null}
            </>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
