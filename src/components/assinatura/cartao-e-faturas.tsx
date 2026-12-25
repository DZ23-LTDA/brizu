import { ExternalLink, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  conteudoDeCartaoEFaturas,
  type CobrancaDaLoja,
} from "@/lib/financeiro/billing/cartao-e-faturas";

/**
 * O caminho da dona para trocar o cartão e ver as faturas, na página segura do provedor. Aparece em
 * todos os estados: sem cadastro no provedor, explica o motivo e não mostra botão. Fora do app
 * nativo (regra das lojas).
 */
export function CartaoEFaturas({
  cobranca,
  acesso,
  falhou,
  tentando,
  onTentarDeNovo,
  abrindo,
  onAbrir,
}: {
  cobranca: CobrancaDaLoja | undefined;
  acesso: string | null;
  falhou: boolean;
  tentando: boolean;
  onTentarDeNovo: () => void;
  abrindo: boolean;
  onAbrir: () => void;
}) {
  const conteudo = cobranca ? conteudoDeCartaoEFaturas(cobranca, acesso) : null;
  return (
    <Card className="so-web">
      <CardHeader className="pb-3">
        <CardTitle className="text-lg">Cartão e faturas</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm text-muted-foreground">
        {conteudo ? (
          <>
            <p className="max-w-prose leading-relaxed">{conteudo.texto}</p>
            {conteudo.abre && (
              <Button variant="outline" className="gap-2" disabled={abrindo} onClick={onAbrir}>
                Abrir cartão e faturas
                {abrindo ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                ) : (
                  <ExternalLink className="h-4 w-4" aria-hidden />
                )}
              </Button>
            )}
          </>
        ) : falhou ? (
          <div role="alert" className="space-y-4">
            <p className="max-w-prose leading-relaxed">
              Não conseguimos conferir o cartão e as faturas agora. Seu plano não mudou.
            </p>
            <Button variant="outline" disabled={tentando} onClick={onTentarDeNovo}>
              {tentando && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
              Tentar de novo
            </Button>
          </div>
        ) : (
          <div role="status" aria-label="Carregando cartão e faturas" className="space-y-3">
            <Skeleton className="h-4 w-full max-w-md" />
            <Skeleton className="h-9 w-44" />
          </div>
        )}
      </CardContent>
    </Card>
  );
}
