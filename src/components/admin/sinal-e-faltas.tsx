import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { Link } from "@tanstack/react-router";
import { QrCode } from "lucide-react";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { supabase } from "@/integrations/supabase/client";
import { formatMoney } from "@/lib/comum/format";
import { janelaDoPeriodo } from "@/lib/loja/inicio-periodo";
import { lerTodasAsPaginas } from "@/lib/comum/leitura-paginada";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

/**
 * Card "Sinal e faltas" do painel da dona (frente G3 do PLANO-BRIZU; título e
 * período decididos pelo orquestrador: últimos 30 dias). Só dados reais:
 *  - sinal recebido: customer_payments da loja com deposit_amount_cents
 *    preenchido (a cobrança foi menor que o preço: é sinal), pago (PAID ou
 *    PARTIALLY_REFUNDED, como pagamento-agendamento.server.ts) pela Stripe, com
 *    paid_at no período, menos o que foi estornado;
 *  - agendamentos com sinal pago (distintos);
 *  - faltas: agendamentos com status no_show no período.
 * O sistema não sabe quem TERIA faltado; por isso o card não diz "faltas
 * evitadas". A RLS de customer_payments só deixa o DONO PRINCIPAL ler: para
 * qualquer outro papel a leitura viria vazia (pareceria R$ 0,00), então o card
 * confere is_shop_primary_owner e não aparece para quem não é o dono.
 */
type ResumoSinal = {
  sinalCentavos: number;
  agendamentosComSinal: number;
  faltas: number;
};

/** O usuário da sessão é o dono principal? (a função compara com auth.uid()) */
async function ehDonoPrincipal(shopId: string, userId: string): Promise<boolean> {
  const dono = await supabase.rpc("is_shop_primary_owner", { _shop_id: shopId, _user_id: userId });
  if (dono.error) throw new Error("Não foi possível conferir o acesso");
  return dono.data === true;
}

type LinhaSinal = {
  id: string;
  paid_at: string;
  deposit_amount_cents: number | null;
  refunded_cents: number | null;
  appointment_id: string | null;
};

/**
 * O PostgREST corta cada resposta em max-rows (1000): lê a consulta inteira
 * por CURSOR na ordem (paid_at, id), com o leitor comum
 * (src/lib/comum/leitura-paginada.ts): um pagamento que sai no meio da leitura não
 * desloca as páginas seguintes. A janela fecha em `ate`, fixado ANTES da 1ª
 * página: um sinal pago durante a leitura tem paid_at depois de `ate`, fica de
 * fora de todas as páginas e entra na próxima atualização do card (um id
 * aleatório menor que o cursor não o esconde, porque a ordem começa por
 * paid_at). Acima do teto do leitor é erro, nunca uma soma cortada.
 */
async function lerSinaisPagos(shopId: string, desde: Date, ate: Date): Promise<LinhaSinal[]> {
  const r = await lerTodasAsPaginas<LinhaSinal>(async (depoisDe, tamanho) => {
    let consulta = supabase
      .from("customer_payments")
      .select("id, deposit_amount_cents, refunded_cents, appointment_id, status, paid_at")
      .eq("shop_id", shopId)
      .eq("provider", "STRIPE")
      .not("deposit_amount_cents", "is", null)
      // sinal é de um agendamento: pagamento sem agendamento não entra
      .not("appointment_id", "is", null)
      .in("status", ["PAID", "PARTIALLY_REFUNDED"])
      .gte("paid_at", desde.toISOString())
      .lte("paid_at", ate.toISOString());
    if (depoisDe) {
      // cursor (paid_at, id), como a Agenda: a página começa depois da última
      // linha lida nessa ordem total
      consulta = consulta
        .gte("paid_at", depoisDe.paid_at)
        .or(
          `paid_at.gt."${depoisDe.paid_at}",and(paid_at.eq."${depoisDe.paid_at}",id.gt.${depoisDe.id})`,
        );
    }
    const { data, error } = await consulta
      .order("paid_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(tamanho);
    return { data: (data ?? null) as LinhaSinal[] | null, error };
  });
  if (r.tipo !== "ok") throw new Error("Não foi possível carregar os sinais");
  return r.linhas;
}

async function lerResumoSinal(shopId: string, desde: Date, ate: Date): Promise<ResumoSinal> {
  const [pagamentos, faltas] = await Promise.all([
    lerSinaisPagos(shopId, desde, ate),
    supabase
      .from("appointments")
      .select("id", { count: "exact", head: true })
      .eq("shop_id", shopId)
      .eq("status", "no_show")
      .gte("starts_at", desde.toISOString())
      .lte("starts_at", ate.toISOString()),
  ]);
  if (faltas.error) throw new Error("Não foi possível carregar as faltas");

  // o líquido de cada sinal (pago menos estornado), só de pagamento com
  // agendamento; o estornado por inteiro não conta nem como valor nem como
  // agendamento com sinal pago
  const liquidos = pagamentos
    .map((p) => ({
      agendamento: p.appointment_id,
      centavos: Math.max(0, Number(p.deposit_amount_cents ?? 0) - Number(p.refunded_cents ?? 0)),
    }))
    .filter(
      (p): p is { agendamento: string; centavos: number } =>
        Boolean(p.agendamento) && p.centavos > 0,
    );
  const sinalCentavos = liquidos.reduce((soma, p) => soma + p.centavos, 0);
  const agendamentosComSinal = new Set(liquidos.map((p) => p.agendamento)).size;
  return { sinalCentavos, agendamentosComSinal, faltas: faltas.count ?? 0 };
}

export function SinalEFaltas({
  shopId,
  userId,
  dias,
  fuso,
}: {
  shopId: string;
  /** shops.timezone: o período começa à meia-noite da loja */
  fuso: string;
  userId: string;
  dias: number;
}) {
  // 1º: o dono principal? Só depois o card aparece (nada de título e esqueleto
  // piscando para quem não vê os recebimentos)
  const dono = useQuery({
    queryKey: ["painel-sinal-e-faltas-dono", shopId, userId],
    queryFn: () => ehDonoPrincipal(shopId, userId),
    // confere de novo a cada abertura do card e a cada volta à aba (número só
    // com a conferência atual, mesmo que pisque). Explícito porque o padrão do
    // app (src/router.tsx) guarda por 60 s e não reconfere no foco.
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  });
  // confirmado = a conferência ATUAL passou; durante uma reconferência em
  // andamento o "sim" antigo não vale (nem para ler nem para mostrar números)
  // "conferindo" inclui a conferência PAUSADA (sem rede o react-query deixa o
  // fetchStatus em "paused" e isFetching falso): o "sim" antigo também não vale
  const conferindo = dono.fetchStatus !== "idle";
  const confirmado = dono.status === "success" && dono.data === true && !conferindo;
  const reconferindo = dono.data === true && conferindo;
  const consulta = useQuery({
    // a chave inclui o momento da conferência atual: cada reconferência que
    // passa pede uma leitura nova, e número lido antes dela nunca reaparece
    queryKey: ["painel-sinal-e-faltas", shopId, dias, fuso, dono.dataUpdatedAt],
    // só lê com o dono confirmado AGORA: numa reconferência que falhou, nem
    // busca de novo os números
    enabled: confirmado,
    queryFn: () => {
      // um só "agora" para as duas leituras, e a MESMA janela do seletor do
      // Início: últimos `dias` dias no relógio da loja, contando hoje
      const { desde, ate } = janelaDoPeriodo(dias, fuso);
      return lerResumoSinal(shopId, desde, ate);
    },
  });

  // dono não confirmado (não é, a conferência falhou) ou reconferência em
  // andamento: os números do card saem do cache, e o que aparecer depois é
  // sempre uma leitura feita com a conferência atual já passada
  const queryClient = useQueryClient();
  useEffect(() => {
    if (dono.isError || dono.data === false || reconferindo) {
      // cancela antes a leitura que estiver no meio: o resultado dela é
      // descartado e não repovoa o cache depois da revogação
      const numeros = { queryKey: ["painel-sinal-e-faltas", shopId] };
      void queryClient.cancelQueries(numeros).finally(() => queryClient.removeQueries(numeros));
    }
  }, [dono.isError, dono.data, reconferindo, queryClient, shopId]);

  // a dona JÁ confirmada cuja reconferência falhou (rede, servidor): o card
  // fica, com o erro e "Tentar de novo", e nenhum número até a reconferência
  // passar (para ela, sumir sem aviso pareceria defeito)
  const reconferenciaFalhou = dono.isError && dono.data === true && !conferindo;

  // só o dono principal CONFIRMADO vê os números (a RLS dos recebimentos é
  // dele): enquanto confere pela 1ª vez, para quem não é dono e se a 1ª
  // conferência falhar, nada aparece
  if (!confirmado && !reconferenciaFalhou && !reconferindo) return null;

  return (
    <Card className="border-gold/5 overflow-hidden" data-conferido="painel-sinal-e-faltas">
      <CardHeader className="pb-2 border-b border-border/50 bg-muted/20">
        <CardTitle className="text-sm font-bold text-muted-foreground flex items-center gap-2">
          <QrCode className="h-4 w-4 text-gold-ink" aria-hidden="true" /> Sinal e faltas
        </CardTitle>
      </CardHeader>
      <CardContent className="pt-6 space-y-4">
        {reconferindo ? (
          <div className="space-y-3" aria-busy="true" aria-label="Conferindo o acesso">
            <Skeleton className="h-8 w-1/2" />
            <Skeleton className="h-4 w-full" />
          </div>
        ) : !confirmado ? (
          <AvisoDeErro
            mensagem="Não foi possível conferir o acesso"
            onTentar={() => void dono.refetch()}
            tentando={conferindo}
          />
        ) : consulta.isPending ? (
          <div className="space-y-3" aria-busy="true" aria-label="Carregando sinal e faltas">
            <Skeleton className="h-8 w-1/2" />
            <Skeleton className="h-4 w-full" />
          </div>
        ) : consulta.isError ? (
          <AvisoDeErro
            mensagem={mensagemDeErroParaTela(consulta.error, "Falha ao carregar. Tente de novo.")}
            onTentar={() => void consulta.refetch()}
            tentando={consulta.isFetching}
          />
        ) : (
          <Resumo resumo={consulta.data} dias={dias} />
        )}
      </CardContent>
    </Card>
  );
}

function Resumo({ resumo, dias }: { resumo: ResumoSinal; dias: number }) {
  const semSinal = resumo.agendamentosComSinal === 0;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground font-bold">Sinal recebido</p>
          <p className="text-xl font-bold">{formatMoney(resumo.sinalCentavos / 100)}</p>
          <p className="text-xs text-muted-foreground">
            {resumo.agendamentosComSinal === 1
              ? "1 agendamento com sinal pago"
              : `${resumo.agendamentosComSinal} agendamentos com sinal pago`}
          </p>
        </div>
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground font-bold">Faltas</p>
          <p className="text-xl font-bold text-status-faltou-fg">{resumo.faltas}</p>
          <p className="text-xs text-muted-foreground">no mesmo período</p>
        </div>
      </div>
      <p className="text-xs text-muted-foreground">Últimos {dias} dias.</p>
      {semSinal && (
        <div className="rounded-lg border border-border/50 bg-muted/50 p-3 space-y-2">
          <p className="text-xs text-muted-foreground">
            Nenhum sinal recebido no período. Com o sinal via Pix ligado, o horário do agendamento
            online só é confirmado depois do pagamento.
          </p>
          <Button asChild variant="outline" size="sm" className="any-pointer-coarse:min-h-11">
            <Link to="/admin/configuracoes/recebimentos">Configurar o sinal</Link>
          </Button>
        </div>
      )}
    </div>
  );
}
