import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { CheckCircle2, Clock, AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { useAuth } from "@/hooks/use-auth";
import { ID_DE_SESSAO } from "@/lib/financeiro/billing/confirmacao-do-checkout";
import { confirmarCheckoutDoPlano } from "@/lib/financeiro/billing/confirmacao-do-checkout.functions";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Busca = { loja?: string; sessao?: string };

export const Route = createFileRoute("/_authenticated/app/pagamento/sucesso")({
  // loja e sessão vêm do success_url (checkout-do-plano.server.ts); são só
  // pistas: o servidor confere na Stripe que a sessão é desta loja e de quem
  // está logado antes de qualquer "aprovado"
  validateSearch: (search: Record<string, unknown>): Busca => ({
    loja: typeof search.loja === "string" && UUID.test(search.loja) ? search.loja : undefined,
    sessao:
      typeof search.sessao === "string" && ID_DE_SESSAO.test(search.sessao)
        ? search.sessao
        : undefined,
  }),
  component: PagamentoSucessoPage,
});

/** Estados que ainda podem mudar sozinhos: a tela pergunta de novo. */
const AINDA_MUDA = new Set(["processando", "indisponivel"]);
const INTERVALO_MS = 5000;
const MAX_CONSULTAS = 120;

/**
 * Retorno do checkout do plano (Stripe `success_url`).
 *
 * Voltar à tela não prova pagamento, e o estado atual do plano da loja também
 * não (TEC-11: uma loja já em teste ou ativa que desistiu do novo checkout
 * apareceria como "aprovado"). A tela só afirma aprovação quando o servidor
 * conferiu ESTA sessão na Stripe (`confirmarCheckoutDoPlano`). Sem sessão no
 * endereço, ela não afirma nada e indica onde conferir o plano.
 */
function PagamentoSucessoPage() {
  const { loja, sessao } = Route.useSearch();
  const { user, loading: carregandoLogin } = useAuth();
  const temPista = !!loja && !!sessao;

  // contador próprio de consultas: o ref decide o próximo intervalo e o estado
  // faz a tela renderizar de novo quando as tentativas acabam
  const consultas = useRef(0);
  const [esgotadas, setEsgotadas] = useState(false);

  const { data, isLoading, isError } = useQuery({
    queryKey: ["pagamento-sucesso", user?.id ?? null, loja ?? null, sessao ?? null],
    enabled: !!user && temPista,
    queryFn: async () => {
      consultas.current += 1;
      try {
        return await confirmarCheckoutDoPlano({ data: { loja: loja!, sessao: sessao! } });
      } finally {
        if (consultas.current >= MAX_CONSULTAS) setEsgotadas(true);
      }
    },
    // tenta por até ~10 minutos (Pix pode demorar), também depois de erro de
    // rede; esgotado, para de perguntar à Stripe e a tela diz que não confirmou
    refetchInterval: (query) => {
      if (consultas.current >= MAX_CONSULTAS) return false;
      const deNovo =
        query.state.status === "error" || AINDA_MUDA.has(query.state.data?.estado ?? "");
      return deNovo ? INTERVALO_MS : false;
    },
    refetchIntervalInBackground: false,
  });

  const estado = data?.estado;
  const aprovado = estado === "aprovado";
  const expirada = estado === "expirada";
  // esgotou as tentativas sem confirmação: não fica "confirmando" para sempre
  const esgotou = !aprovado && esgotadas;
  const semLeitura =
    !aprovado && !expirada && !esgotou && (estado === "indisponivel" || (isError && !data));
  const confirmando =
    !aprovado &&
    !expirada &&
    !semLeitura &&
    !esgotou &&
    temPista &&
    (isLoading || estado === "processando");

  return (
    <div className="container max-w-md py-12">
      <Card>
        <CardContent className="pt-8 text-center space-y-4">
          {carregandoLogin && !aprovado ? (
            // login ainda carregando: estado neutro, nunca uma conclusão negativa
            <>
              <Clock className="h-16 w-16 text-muted-foreground mx-auto animate-pulse" />
              <h1 className="text-2xl font-bold">Carregando…</h1>
            </>
          ) : aprovado ? (
            <>
              <CheckCircle2 className="h-16 w-16 text-status-sucesso-fg mx-auto" />
              <h1 className="text-2xl font-bold">Pagamento aprovado</h1>
              <p className="text-muted-foreground">
                O provedor confirmou a cobrança. Seu plano é ativado em instantes.
              </p>
            </>
          ) : expirada ? (
            <>
              <AlertCircle className="h-16 w-16 text-status-aviso-fg mx-auto" />
              <h1 className="text-2xl font-bold">Endereço de confirmação antigo</h1>
              <p className="text-muted-foreground">
                Este endereço é de um pagamento de mais de um dia atrás. Confira a situação do seu
                plano em Minha Assinatura.
              </p>
            </>
          ) : semLeitura ? (
            <>
              <AlertCircle className="h-16 w-16 text-status-aviso-fg mx-auto" />
              <h1 className="text-2xl font-bold">Não conseguimos conferir agora</h1>
              <p className="text-muted-foreground">
                Não foi possível consultar o pagamento. Vamos tentar de novo sozinhos; se continuar
                assim, recarregue a página em instantes.
              </p>
            </>
          ) : confirmando ? (
            <>
              <Clock className="h-16 w-16 text-muted-foreground mx-auto animate-pulse" />
              <h1 className="text-2xl font-bold">Confirmando o pagamento…</h1>
              <p className="text-muted-foreground">
                Estamos aguardando a confirmação do provedor. No Pix, pode levar alguns minutos.
              </p>
            </>
          ) : (
            <>
              <AlertCircle className="h-16 w-16 text-status-aviso-fg mx-auto" />
              <h1 className="text-2xl font-bold">Ainda não confirmamos</h1>
              <p className="text-muted-foreground">
                Não encontramos um pagamento concluído para este retorno. Se você desistiu no meio,
                nada foi cobrado. Confira a situação do plano em Minha Assinatura.
              </p>
            </>
          )}
          <Button asChild className="w-full">
            <Link to="/admin/assinaturas">Ver minha assinatura</Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
