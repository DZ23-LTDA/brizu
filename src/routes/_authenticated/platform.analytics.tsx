import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { CaminhoAteAssinar } from "@/components/platform/caminho-ate-assinar";
import { ExplicacaoDoNumero } from "@/components/platform/explicacao-do-numero";
import { Card } from "@/components/ui/card";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { explicacoes, porcento, reais } from "@/lib/plataforma/numeros-da-plataforma";
import { platformAnalyticsOverview } from "@/lib/plataforma/platform-ops.functions";

export const Route = createFileRoute("/_authenticated/platform/analytics")({
  component: AnalyticsPage,
});

function AnalyticsPage() {
  const fn = useServerFn(platformAnalyticsOverview);
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ["platform-analytics"],
    queryFn: () => fn(),
  });

  // com dados de uma leitura anterior, a tela os mantém e avisa que a atualização falhou
  const aviso = error && (
    <AvisoDeErro
      mensagem={mensagemDeErroParaTela(error)}
      onTentar={() => void refetch()}
      tentando={isFetching}
    />
  );
  if (aviso && !data) return aviso;
  if (!data) return <div className="text-sm">Carregando métricas...</div>;

  const regra = explicacoes(data);
  const cards = [
    { label: "Receita mensal", value: reais(data.mrr_cents), linhas: regra.mrr },
    { label: "Receita anual", value: reais(data.arr_cents), linhas: regra.arr },
    { label: "Média por assinatura", value: reais(data.arpu_cents), linhas: regra.arpu },
    { label: "Vendas em 30 dias", value: reais(data.gmv_30d_cents), linhas: regra.gmv },
    {
      label: "Cancelamentos em 30 dias",
      value: porcento(data.churn_rate_30d),
      linhas: regra.churn,
    },
    {
      label: "Teste que virou assinatura",
      value: porcento(data.trial_conversion_rate),
      linhas: regra.conversao,
    },
    {
      label: "Novos em 30 dias",
      value: `${data.growth.new_30d} (${data.growth.new_prev_30d})`,
      linhas: regra.novos,
    },
  ];
  const situacoes = [
    { label: "Total", value: data.counts.total, cor: "" },
    { label: "Ativos", value: data.counts.active, cor: "text-status-sucesso-fg" },
    { label: "Em teste", value: data.counts.trialing, cor: "text-status-info-fg" },
    { label: "Pagamento atrasado", value: data.counts.past_due, cor: "text-status-aviso-fg" },
    { label: "Cancelados", value: data.counts.canceled, cor: "text-destructive" },
  ];

  return (
    <div className="space-y-6">
      {aviso}
      <header>
        <h1 className="text-2xl font-bold">Números da plataforma</h1>
        <p className="text-sm text-muted-foreground">
          Somados no banco, com a regra de cada um embaixo.
        </p>
      </header>

      {data.counts.total === 0 && (
        <Card className="p-6 text-sm text-muted-foreground">Ainda não há estabelecimentos.</Card>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {cards.map((c) => (
          <Card key={c.label} className="p-5">
            <div className="text-xs text-muted-foreground">{c.label}</div>
            <div className="mt-1 text-2xl font-bold">{c.value}</div>
            <ExplicacaoDoNumero linhas={c.linhas} />
          </Card>
        ))}
      </div>

      <Card className="p-5">
        <h2 className="font-semibold mb-3">Situação dos estabelecimentos</h2>
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 text-sm">
          {situacoes.map((s) => (
            <div key={s.label}>
              <div className="text-muted-foreground">{s.label}</div>
              <div className={`text-xl font-bold ${s.cor}`}>{s.value}</div>
            </div>
          ))}
        </div>
        <ExplicacaoDoNumero linhas={regra.ativos} />
      </Card>

      <CaminhoAteAssinar />
    </div>
  );
}
