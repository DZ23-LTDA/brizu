import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { ExplicacaoDoNumero } from "@/components/platform/explicacao-do-numero";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { explicacoes, porcento, reais } from "@/lib/plataforma/numeros-da-plataforma";
import { platformAnalyticsOverview } from "@/lib/plataforma/platform-ops.functions";
import { MARCA } from "@/lib/infra/marca";

export const Route = createFileRoute("/_authenticated/platform/")({
  component: PlatformDashboard,
});

function PlatformDashboard() {
  const fn = useServerFn(platformAnalyticsOverview);
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ["platform-analytics-mini"],
    queryFn: () => fn(),
  });

  const regra = data && explicacoes(data);
  const espera = error ? "sem dados" : "…";
  const stats = [
    { label: "Receita mensal", value: data ? reais(data.mrr_cents) : espera, linhas: regra?.mrr },
    {
      label: "Estabelecimentos ativos",
      value: data ? String(data.counts.active) : espera,
      linhas: regra?.ativos,
    },
    {
      label: "Cancelamentos em 30 dias",
      value: data ? porcento(data.churn_rate_30d) : espera,
      linhas: regra?.churn,
    },
    {
      label: "Teste que virou assinatura",
      value: data ? porcento(data.trial_conversion_rate) : espera,
      linhas: regra?.conversao,
    },
  ];

  return (
    <div className="space-y-6">
      <header className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">Visão geral da plataforma</h1>
        <div className="flex gap-2">
          <Link to="/platform/create-shop">
            <Button>+ Nova empresa</Button>
          </Link>
          <Link to="/platform/analytics">
            <Button variant="outline">Ver todos os números</Button>
          </Link>
        </div>
      </header>

      {error && (
        <AvisoDeErro
          mensagem={mensagemDeErroParaTela(error)}
          onTentar={() => void refetch()}
          tentando={isFetching}
        />
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {stats.map((s) => (
          <Card key={s.label} className="p-5">
            <div className="text-sm text-muted-foreground">{s.label}</div>
            <div className="mt-2 text-2xl font-bold">{s.value}</div>
            <ExplicacaoDoNumero linhas={s.linhas ?? []} />
          </Card>
        ))}
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-sm">
        {[
          { to: "/platform/barbershops", label: "Estabelecimentos" },
          { to: "/platform/users", label: "Usuários" },
          { to: "/platform/billing", label: "Cobrança" },
          { to: "/platform/recovery", label: "Recuperação de acesso" },
          { to: "/platform/sofia", label: "Operação da Sofia" },
          { to: "/platform/whatsapp", label: "Operação do WhatsApp" },
          { to: "/platform/security", label: "Segurança" },
          { to: "/platform/health", label: "Saúde" },
        ].map((l) => (
          <Link key={l.to} to={l.to}>
            <Card className="p-4 hover:bg-accent transition">{l.label}</Card>
          </Link>
        ))}
      </div>
      {/* ============================================================
          SISTEMAS DZ23 -- os 3 sites num unico login (ordem do dono)
          mesmo auth/ Supabase para os 3: um login vale para todos.
          ============================================================ */}
      <div>
        <h2 className="text-sm font-semibold text-muted-foreground mb-3">Sistemas</h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {[
            {
              nome: "DZ23 Core",
              desc: "Plataforma: contas, planos, billing e a Sofia",
              href: "https://www.dz23.com.br/app",
              cor: "from-status-info/10 to-status-info/0 border-status-info/30",
            },
            {
              nome: "Brizu",
              desc: "Beleza e bem-estar: agenda, caixa, comissões e equipe",
              href: `${MARCA.origem}/admin`,
              cor: "from-status-aviso/10 to-status-aviso/0 border-status-aviso/30",
            },
            {
              nome: "DZ23 Beleza",
              desc: "Salões e estética: agenda, clientes e financeiro",
              href: "https://dz23beleza.com.br/admin",
              cor: "from-status-faltou/10 to-status-faltou/0 border-status-faltou/30",
            },
          ].map((s) => (
            <a
              key={s.nome}
              href={s.href}
              target="_blank"
              rel="noopener noreferrer"
              className={`block rounded-lg border bg-gradient-to-br p-5 transition hover:brightness-110 ${s.cor}`}
            >
              <div className="font-semibold">{s.nome}</div>
              <div className="mt-1 text-sm text-muted-foreground">{s.desc}</div>
              <div className="mt-3 text-xs underline underline-offset-4 opacity-70">
                abrir painel →
              </div>
            </a>
          ))}
        </div>
      </div>
    </div>
  );
}
