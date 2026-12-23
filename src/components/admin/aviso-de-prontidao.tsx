import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, AlertTriangle, ChevronRight } from "lucide-react";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useUserContexts } from "@/hooks/use-contexts";
import { useEstadoDoPlano } from "@/hooks/use-estado-do-plano";
import { supabase } from "@/integrations/supabase/client";
import { gerenciaALoja } from "@/lib/loja/gerencia-da-loja";
import { itensDeProntidao } from "@/lib/loja/motivos-de-prontidao";

/**
 * Aviso do Início com o que falta para a empresa receber agendamento online (o contexto e a razão de ser
 * estão em src/lib/loja/motivos-de-prontidao.ts). Os motivos de plano trazem o texto do estado de acesso
 * (carência com o dia do fim, modo de leitura) e o botão "Ver plano" só aparece para quem gerencia a loja. Hoje a leitura
 * (barber_onboarding_readiness) é só da dona, então a trava do botão é defesa: vale se a leitura abrir para a
 * gestão ou para a equipe.
 */
export function AvisoDeProntidao({ shopId }: { shopId: string | undefined }) {
  const estadoDoPlano = useEstadoDoPlano(shopId);
  // o vencimento (shops.plan_expires_at) só é lido na CARÊNCIA, para dizer até quando ela vai: a lista de
  // colunas do hook da loja não o traz, e não vale uma leitura em todo Início por causa de um estado raro
  const naCarencia =
    String(estadoDoPlano?.access ?? "")
      .trim()
      .toUpperCase() === "GRACE";
  const vencimento = useQuery({
    queryKey: ["shop-plan-expires-at", shopId],
    enabled: !!shopId && naCarencia,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("shops")
        .select("plan_expires_at")
        .eq("id", shopId!)
        .maybeSingle();
      if (error) throw error;
      return (data as { plan_expires_at: string | null } | null)?.plan_expires_at ?? null;
    },
  });
  // leitura que falha ou não chegou: a frase sem data (nunca um dia inventado)
  const planExpiresAt = vencimento.isSuccess ? vencimento.data : null;
  const { contexts } = useUserContexts();
  const prontidao = useQuery({
    queryKey: ["shop-readiness", shopId],
    enabled: !!shopId,
    queryFn: async () => {
      /*
       * `barber_onboarding_readiness`, NÃO `shop_ready_for_bookings`.
       *
       * As duas devolvem (ready, missing), mas só esta tem GRANT para
       * `authenticated` — conferido em pg_proc.proacl:
       *
       *   shop_ready_for_bookings .... postgres, service_role   (SEM authenticated)
       *   barber_onboarding_readiness  postgres, authenticated
       *
       * A primeira versão deste componente chamava a errada: o RPC devolvia
       * erro de permissão, o `isError` escondia o banner, e o painel continuava
       * sem dizer nada ao dono — exatamente o defeito que este aviso existe
       * para corrigir. Só apareceu porque fui olhar a tela depois do deploy.
       *
       * Esta é SECURITY DEFINER, exige `owner_id = auth.uid()` e
       * `business_type = 'barbearia'`, e delega a checagem canônica para
       * shop_ready_for_bookings — então o diagnóstico é o mesmo.
       */
      const { data, error } = await supabase.rpc(
        "barber_onboarding_readiness" as never,
        {
          _shop_id: shopId,
        } as never,
      );
      if (error) throw error;
      const linha = Array.isArray(data) ? data[0] : data;
      return (linha ?? { ready: true, missing: [] }) as { ready: boolean; missing: string[] };
    },
    refetchInterval: 60_000,
  });

  if (!shopId) return null;
  // sem a conferência, o dono não pode achar que a página está no ar só porque
  // nada apareceu (PLANO-BRIZU 2.3b)
  if (prontidao.isError) {
    return (
      <AvisoDeErro
        mensagem="Não foi possível conferir se a sua empresa já recebe agendamentos online."
        onTentar={() => void prontidao.refetch()}
        tentando={prontidao.isFetching}
      />
    );
  }
  const dados = prontidao.data;
  if (!dados || dados.ready) return null;

  const faltas = itensDeProntidao(dados.missing ?? [], estadoDoPlano, planExpiresAt);
  if (faltas.length === 0) return null;

  return (
    <Card className="border-status-aviso/40 bg-status-aviso/5">
      <CardHeader className="pb-3">
        <CardTitle className="titulo-cartao flex items-center gap-2">
          <AlertTriangle className="h-5 w-5 text-status-aviso-fg" aria-hidden="true" />
          Sua empresa ainda não aparece para agendamento online
        </CardTitle>
        <CardDescription>
          Falta {faltas.length === 1 ? "1 item" : `${faltas.length} itens`}. Enquanto isso, o link
          público responde “ainda não está recebendo agendamentos”.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {faltas.map((falta) => (
          <div
            key={falta.texto}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-background/70 px-3 py-2 text-sm"
          >
            <span className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 text-status-aviso-fg" aria-hidden="true" />
              {falta.texto}
            </span>
            {falta.ehDePlano && !(shopId && gerenciaALoja(contexts, shopId)) ? null : (
              <Button asChild size="sm" variant="outline">
                <Link to={falta.para}>
                  {falta.acao}
                  <ChevronRight className="ml-1 h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              </Button>
            )}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
